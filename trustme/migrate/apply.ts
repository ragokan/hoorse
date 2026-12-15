// The instance-dependent half of the Trustme migration, run once the Trustme OpenCode instance is up:
//   - project names and icons via opencode-improved's projects.update RPC (PNG data URI + colour)
//   - paused automations from old schedules via OpenCode's native automation API (after the main session exists)
// Nothing here runs during a migrate --dry-run; apply only ever talks to the instance passed by --root/service.json.
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

export interface ManifestAgent {
  slug: string;
  id: string;
  name: string;
  directory: string;
  icon: string;
  color: string;
  png: string;
}

export interface ManifestAutomation {
  agent: string;
  directory: string;
  name: string;
  prompt: string;
  trigger: { type: "cron"; cron: string; tz: string };
  paused: boolean;
}

export interface MigrationManifest {
  version: number;
  agents: ManifestAgent[];
  automations: ManifestAutomation[];
}

export interface ApplyOptions {
  root: string;
  applyIcons?: boolean;
  applyAutomations?: boolean;
  baseUrl?: string;
  password?: string;
  controlDir?: string;
  fetch?: typeof fetch;
  log?: (line: string) => void;
  timeoutMs?: number;
}

export interface ApplyOutcome {
  icons: Array<{ slug: string; status: "applied" | "unchanged"; projectID: string }>;
  automations: Array<{ agent: string; name: string; status: string; id?: string }>;
}

interface ServiceConfig {
  hostname?: string;
  port?: number;
  password?: string;
}

export function readManifest(root: string): MigrationManifest {
  const file = join(root, "migrate", "manifest.json");
  if (!existsSync(file)) throw new Error(`migration manifest not found: ${file}`);
  const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
    throw new Error("migration manifest is not an object");
  const manifest = parsed as MigrationManifest;
  if (!Array.isArray(manifest.agents) || !Array.isArray(manifest.automations))
    throw new Error("migration manifest has no agents/automations arrays");
  return manifest;
}

function readService(root: string): { baseUrl: string; password: string } {
  const file = join(root, "opencode", "config", "opencode", "service.json");
  if (!existsSync(file)) throw new Error(`instance service.json not found: ${file}`);
  const config = JSON.parse(readFileSync(file, "utf8")) as ServiceConfig;
  if (!config.password) throw new Error("instance service.json has no password");
  if (!config.port) throw new Error("instance service.json has no port");
  return {
    baseUrl: `http://${config.hostname ?? "127.0.0.1"}:${config.port}`,
    password: config.password,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function unwrap(value: unknown): unknown {
  return isRecord(value) && "data" in value ? value.data : value;
}

class InstanceClient {
  readonly baseUrl: string;
  readonly auth: string;
  readonly fetchImpl: typeof fetch;
  constructor(baseUrl: string, password: string, fetchImpl: typeof fetch) {
    this.baseUrl = baseUrl.replace(/\/$/, "");
    this.auth = `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`;
    this.fetchImpl = fetchImpl;
  }
  async request(
    method: string,
    path: string,
    options: { directory?: string; body?: unknown; signal?: AbortSignal } = {},
  ): Promise<{ status: number; json: unknown; text: string }> {
    const headers: Record<string, string> = { authorization: this.auth };
    if (options.directory !== undefined)
      headers["x-opencode-directory"] = encodeURIComponent(options.directory);
    if (options.body !== undefined) headers["content-type"] = "application/json";
    const response = await this.fetchImpl(`${this.baseUrl}${path}`, {
      method,
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: options.signal,
    });
    const text = await response.text();
    let json: unknown;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      json = undefined;
    }
    if (!response.ok)
      throw new Error(`${method} ${path} failed (${response.status}): ${text.slice(0, 400)}`);
    return { status: response.status, json, text };
  }
  async pluginReady(directory: string, timeoutMs: number): Promise<void> {
    const url = `${this.baseUrl}/api/plugin?location[directory]=${encodeURIComponent(directory)}`;
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const response = await this.fetchImpl(url, { headers: { authorization: this.auth } });
      if (response.ok) {
        const body: unknown = await response.json();
        const rows = isRecord(body) && Array.isArray(body.data) ? body.data : [];
        if (rows.some((row) => isRecord(row) && row.id === "opencode-improved")) return;
      } else {
        await response.text();
      }
      if (Date.now() >= deadline)
        throw new Error(
          `opencode-improved did not activate for ${directory} within ${timeoutMs} ms`,
        );
      await sleep(250);
    }
  }
  async locationProject(directory: string): Promise<string> {
    const { json } = await this.request("GET", "/api/location", { directory });
    const data = unwrap(json);
    if (isRecord(data) && isRecord(data.project) && typeof data.project.id === "string")
      return data.project.id;
    throw new Error(`no project id for ${directory}: ${JSON.stringify(json)}`);
  }
  async rpc(method: string, input: unknown, directory: string): Promise<unknown> {
    const { json } = await this.request("POST", `/api/rpc/opencode-improved/${method}`, {
      directory,
      body: { input },
    });
    if (isRecord(json) && "output" in json) {
      const output = json.output;
      if (isRecord(output) && typeof output._tag === "string" && output._tag === "RpcError")
        throw new Error(`rpc ${method} failed: ${JSON.stringify(output)}`);
      return output;
    }
    return json;
  }
}

function pngDataUri(root: string, agent: ManifestAgent): string {
  const file = join(root, "migrate", agent.png);
  if (!existsSync(file)) throw new Error(`agent icon PNG not found: ${file}`);
  const bytes = readFileSync(file);
  if (bytes.length < 8 || bytes.readUInt32BE(16) !== 256 || bytes.readUInt32BE(20) !== 256)
    throw new Error(`agent icon PNG is not 256×256: ${file}`);
  return `data:image/png;base64,${bytes.toString("base64")}`;
}

async function applyIcon(
  client: InstanceClient,
  root: string,
  controlDir: string,
  agent: ManifestAgent,
  timeoutMs: number,
): Promise<ApplyOutcome["icons"][number]> {
  const projectID = await client.locationProject(agent.directory);
  const override = pngDataUri(root, agent);
  mkdirSync(controlDir, { recursive: true, mode: 0o700 });
  await client.pluginReady(controlDir, timeoutMs);
  const listed = await client.rpc("projects.list", null, controlDir);
  const rows = Array.isArray(listed) ? listed : [];
  const current = rows.find((row) => isRecord(row) && row.id === projectID);
  if (
    isRecord(current) &&
    current.name === agent.name &&
    isRecord(current.icon) &&
    current.icon.override === override &&
    current.icon.color === agent.color
  )
    return { slug: agent.slug, status: "unchanged", projectID };
  await client.rpc(
    "projects.update",
    { projectID, name: agent.name, icon: { override, color: agent.color } },
    controlDir,
  );
  return { slug: agent.slug, status: "applied", projectID };
}

function mainSessionFor(root: string, directory: string): string | undefined {
  const file = join(root, "daemon", "agents.json");
  if (!existsSync(file)) return undefined;
  const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (!isRecord(parsed) || !isRecord(parsed.agents)) return undefined;
  const entry = parsed.agents[directory];
  if (isRecord(entry) && typeof entry.mainSessionId === "string") return entry.mainSessionId;
  return undefined;
}

function matchesAutomation(
  row: Record<string, unknown>,
  automation: ManifestAutomation,
  session: string,
): boolean {
  if (row.name !== automation.name) return false;
  if (!isRecord(row.trigger) || row.trigger.type !== "cron") return false;
  if (row.trigger.cron !== automation.trigger.cron) return false;
  const tz = row.trigger.tz ?? row.tz;
  if (tz !== automation.trigger.tz) return false;
  if (!isRecord(row.action) || row.action.type !== "prompt") return false;
  if (row.action.prompt !== automation.prompt) return false;
  const to = row.action.to;
  return isRecord(to) && to.session === session;
}

async function applyAutomation(
  client: InstanceClient,
  root: string,
  automation: ManifestAutomation,
): Promise<ApplyOutcome["automations"][number]> {
  const session = mainSessionFor(root, automation.directory);
  if (!session)
    return {
      agent: automation.agent,
      name: automation.name,
      status: "skipped: main session not created yet",
    };
  const query = `?directory=${encodeURIComponent(automation.directory)}`;
  const listed = await client.request("GET", `/api/experimental/automation${query}`, {
    directory: automation.directory,
  });
  const rows = unwrap(listed.json);
  const named = (Array.isArray(rows) ? rows : []).filter(
    (row): row is Record<string, unknown> =>
      isRecord(row) && row.name === automation.name && typeof row.id === "string",
  );
  const existing = named.find((row) => matchesAutomation(row, automation, session));
  if (!existing && named.length > 0)
    return {
      agent: automation.agent,
      name: automation.name,
      status: `skipped: existing automation ${String(named[0]!.id)} with this name differs`,
      id: String(named[0]!.id),
    };
  let id: string;
  let status: string | undefined;
  if (existing) {
    id = String(existing.id);
    status = typeof existing.status === "string" ? existing.status : undefined;
  } else {
    const created = await client.request("POST", "/api/experimental/automation", {
      directory: automation.directory,
      body: {
        directory: automation.directory,
        name: automation.name,
        trigger: automation.trigger,
        action: {
          type: "prompt",
          prompt: automation.prompt,
          to: { session },
        },
      },
    });
    const createdData = unwrap(created.json);
    if (!isRecord(createdData) || typeof createdData.id !== "string")
      throw new Error(`automation create returned no id: ${created.text.slice(0, 400)}`);
    id = createdData.id;
    status = typeof createdData.status === "string" ? createdData.status : undefined;
  }
  if (automation.paused && status !== "paused") {
    const paused = await client.request(
      "POST",
      `/api/experimental/automation/${encodeURIComponent(id)}/pause`,
      { directory: automation.directory },
    );
    const pausedData = unwrap(paused.json);
    if (isRecord(pausedData) && typeof pausedData.status === "string") status = pausedData.status;
    if (status !== "paused") throw new Error(`automation ${id} did not pause: status ${status}`);
  }
  return {
    agent: automation.agent,
    name: automation.name,
    status: status ?? "created",
    id,
  };
}

export async function applyInstance(options: ApplyOptions): Promise<ApplyOutcome> {
  const root = options.root;
  const manifest = readManifest(root);
  const service =
    options.baseUrl && options.password
      ? { baseUrl: options.baseUrl, password: options.password }
      : readService(root);
  const client = new InstanceClient(
    options.baseUrl ?? service.baseUrl,
    options.password ?? service.password,
    options.fetch ?? fetch,
  );
  const controlDir =
    options.controlDir ?? join(root, "opencode", "data", "opencode-improved", "control");
  const timeoutMs = options.timeoutMs ?? 20_000;
  const log = options.log ?? (() => undefined);
  const outcome: ApplyOutcome = { icons: [], automations: [] };
  if (options.applyIcons !== false) {
    for (const agent of manifest.agents) {
      const result = await applyIcon(client, root, controlDir, agent, timeoutMs);
      outcome.icons.push(result);
      log(`icon ${agent.slug}: ${result.status} (project ${result.projectID})`);
    }
  }
  if (options.applyAutomations !== false) {
    for (const automation of manifest.automations) {
      const result = await applyAutomation(client, root, automation);
      outcome.automations.push(result);
      log(`automation ${automation.agent} "${automation.name}": ${result.status}`);
    }
  }
  return outcome;
}

interface CliArgs {
  root: string;
  icons: boolean;
  automations: boolean;
  timeoutMs: number;
}

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = {
    root: join(homedir(), ".trustme"),
    icons: true,
    automations: true,
    timeoutMs: 20_000,
  };
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]!;
    if (arg === "--root") args.root = argv[++index] ?? "";
    else if (arg === "--icons-only") args.automations = false;
    else if (arg === "--automations-only") args.icons = false;
    else if (arg === "--timeout") args.timeoutMs = Number(argv[++index] ?? "0");
    else if (arg === "--help" || arg === "-h") {
      console.log(
        "usage: bun trustme/migrate/apply.ts --root <instance root> [--icons-only|--automations-only] [--timeout <ms>]",
      );
      process.exit(0);
    } else throw new Error(`unknown argument ${arg}`);
  }
  if (!args.root) throw new Error("--root needs a path");
  if (!Number.isFinite(args.timeoutMs) || args.timeoutMs <= 0)
    throw new Error("--timeout needs a positive ms value");
  return args;
}

if (import.meta.main) {
  try {
    const args = parseArgs(process.argv.slice(2));
    await applyInstance({
      root: args.root,
      applyIcons: args.icons,
      applyAutomations: args.automations,
      timeoutMs: args.timeoutMs,
      log: (line) => console.log(line),
    });
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
