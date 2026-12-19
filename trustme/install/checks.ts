// trustme/install/checks.ts — acceptance checks for the Trustme install (cutover checklist).
// Every check prints PASS or FAIL; the exit code is 0 only when all pass. Read-only apart from
// one scratch Claude session in <root>/home, which is deleted unless --keep-session is passed.
//
//   bun trustme/install/checks.ts --hostname <tunnel host> [--root DIR] [--checkout DIR]
//        [--oc-plugin DIR] [--daemon-port 3739] [--daemon-password-file FILE]
//        [--expected-coding-pid N] [--coding-registration FILE] [--model claude-haiku-5-5]
//        [--jwt TOKEN | --jwt-file FILE | --tunnel-url URL (with CF_ACCESS_CLIENT_ID / CF_ACCESS_CLIENT_SECRET)]
//        [--turn-timeout-ms N] [--keep-session] [--dry-run] [--json]
//
// Exit codes: 0 all checks pass, 1 a check failed, 2 usage.
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  LocationActivationTimeoutError,
  awaitLocationPlugins,
} from "../../packages/oc-plugin/src/runtime/activation";
import {
  Args,
  DAEMON_PORT,
  EXIT_FAIL,
  EXIT_OK,
  EXIT_USAGE,
  INSTANCE_LABEL,
  UsageError,
  errorMessage,
  expandHome,
  fail,
  homeDir,
  isRecord,
  log,
  readJsonFile,
  run,
} from "./lib";

export interface CheckResult {
  name: string;
  ok: boolean;
  detail: string;
}

export interface ChecksOptions {
  root: string;
  checkout: string;
  ocPlugin: string;
  hostname: string;
  home: string;
  daemonPort: number;
  instancePort: number;
  daemonPasswordFile: string;
  expectedCodingPid?: number;
  codingRegistration: string;
  webRoot: string;
  /** The folder the scratch Claude session is created in (default <root>/home, the instance's home). */
  acceptDir: string;
  model: string;
  jwt?: string;
  tunnelUrl?: string;
  turnTimeoutMs: number;
  keepSession: boolean;
  dryRun: boolean;
  /** Where oc-plugin writes its Claude wrapper scripts: the service's TMPDIR, the login one (default os.tmpdir()). */
  wrapperDir?: string;
}

const USAGE =
  "usage: bun trustme/install/checks.ts --hostname <tunnel host> [--root DIR] [--checkout DIR] [--oc-plugin DIR] [--daemon-port 3739] [--expected-coding-pid N] [--jwt TOKEN | --jwt-file FILE | --tunnel-url URL] [--keep-session] [--dry-run] [--json]";

function readDaemonPort(root: string, fallback: number): number {
  const config = readJsonFile(join(root, "daemon/config.json"));
  const listen = isRecord(config) && isRecord(config.daemon) ? config.daemon.listen : undefined;
  if (typeof listen !== "string") return fallback;
  const match = /:(\d+)$/.exec(listen);
  return match ? Number(match[1]) : fallback;
}

function readInstancePort(root: string): number {
  const service = readJsonFile(join(root, "opencode/config/opencode/service.json"));
  return isRecord(service) && typeof service.port === "number" ? service.port : 49375;
}

function readJwtArg(args: Args): string | undefined {
  let jwt = args.get("jwt")?.trim() || undefined;
  const jwtFile = args.get("jwt-file");
  if (!jwt && jwtFile) {
    const file = resolve(expandHome(jwtFile));
    if (!existsSync(file)) throw new UsageError(`--jwt-file not found: ${file}`);
    jwt = readFileSync(file, "utf8").trim() || undefined;
  }
  return jwt;
}

export function parseChecksArgs(
  argv: string[],
  home: string,
  env: NodeJS.ProcessEnv,
): ChecksOptions {
  const args = new Args(argv, {
    values: [
      "hostname",
      "root",
      "checkout",
      "oc-plugin",
      "daemon-port",
      "daemon-password-file",
      "expected-coding-pid",
      "coding-registration",
      "web-root",
      "model",
      "jwt",
      "jwt-file",
      "tunnel-url",
      "turn-timeout-ms",
    ],
    switches: ["keep-session", "dry-run", "json"],
  });
  if (args.has("help")) throw new UsageError(USAGE);
  if (args.positionals.length) throw new UsageError(`unexpected argument ${args.positionals[0]}`);
  const root = resolve(expandHome(args.get("root", join(home, ".trustme"))!));
  const hostname = args.need("hostname").trim().toLowerCase();
  if (!/^[a-z0-9.-]+$/.test(hostname))
    throw new UsageError(`--hostname must be one hostname, got ${hostname}`);
  const daemonPortText = args.get("daemon-port");
  const daemonPort = daemonPortText ? Number(daemonPortText) : readDaemonPort(root, DAEMON_PORT);
  if (!Number.isInteger(daemonPort) || daemonPort < 1 || daemonPort > 65535) {
    throw new UsageError(`--daemon-port must be a TCP port`);
  }
  const expectedText = args.get("expected-coding-pid");
  if (expectedText !== undefined && !/^\d+$/.test(expectedText)) {
    throw new UsageError("--expected-coding-pid must be a PID");
  }
  const jwt = readJwtArg(args);
  const timeout = Number(args.get("turn-timeout-ms", "180000"));
  if (!Number.isFinite(timeout) || timeout < 1000)
    throw new UsageError("--turn-timeout-ms must be a number >= 1000");
  const checkout = resolve(expandHome(args.get("checkout", join(root, "hoorse"))!));
  return {
    root,
    checkout,
    ocPlugin: resolve(expandHome(args.get("oc-plugin", join(checkout, "packages/oc-plugin"))!)),
    hostname,
    home,
    daemonPort,
    instancePort: readInstancePort(root),
    daemonPasswordFile: resolve(
      expandHome(args.get("daemon-password-file", join(root, "daemon/password"))!),
    ),
    expectedCodingPid: expectedText ? Number(expectedText) : undefined,
    codingRegistration: resolve(
      expandHome(
        args.get("coding-registration", join(home, ".local/state/opencode/service.json"))!,
      ),
    ),
    webRoot: resolve(expandHome(args.get("web-root", join(root, "web"))!)),
    acceptDir: join(root, "home"),
    model: args.get("model", "claude-haiku-5-5")!,
    jwt,
    tunnelUrl:
      args.get("tunnel-url")?.replace(/\/$/, "") ||
      env.TRUSTME_TUNNEL_URL?.replace(/\/$/, "") ||
      undefined,
    turnTimeoutMs: timeout,
    keepSession: args.has("keep-session"),
    dryRun: args.has("dry-run"),
  };
}

interface HttpReply {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

interface RequestInput {
  port: number;
  path: string;
  method?: string;
  headers?: Record<string, string>;
  /** Value for the Host header; loopback host:port when omitted. */
  hostHeader?: string;
  body?: string;
  timeoutMs?: number;
}

export function request(input: RequestInput): Promise<HttpReply> {
  return new Promise((resolvePromise, reject) => {
    const method = input.method ?? "GET";
    const headers: Record<string, string> = { ...input.headers };
    if (input.body !== undefined)
      headers["content-type"] = headers["content-type"] ?? "application/json";
    let hostHeader = input.hostHeader;
    if (hostHeader === undefined) hostHeader = `127.0.0.1:${input.port}`;
    headers.Host = hostHeader;
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port: input.port,
        path: input.path,
        method,
        headers,
        setHost: false,
        timeout: input.timeoutMs ?? 15_000,
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          body += chunk;
        });
        res.on("end", () =>
          resolvePromise({ status: res.statusCode ?? 0, headers: res.headers, body }),
        );
      },
    );
    req.on("timeout", () => {
      req.destroy(new Error(`request timed out after ${input.timeoutMs ?? 15_000} ms`));
    });
    req.on("error", reject);
    if (input.body !== undefined) req.write(input.body);
    req.end();
  });
}

/** Sends a real WebSocket upgrade request over a raw socket and returns the HTTP status code. */
function upgradeStatus(
  port: number,
  path: string,
  hostHeader: string,
  headers: Record<string, string> = {},
): Promise<number> {
  return new Promise((resolvePromise, reject) => {
    const socket = connect(port, "127.0.0.1");
    const key = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64");
    let buffer = "";
    const done = (value: number) => {
      socket.removeAllListeners();
      socket.destroy();
      resolvePromise(value);
    };
    socket.setTimeout(4000, () => done(0));
    socket.once("error", reject);
    socket.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      const match = /^HTTP\/1\.1 (\d{3})/.exec(buffer);
      if (match) done(Number(match[1]));
    });
    socket.on("connect", () => {
      const extra = Object.entries(headers)
        .map(([name, value]) => `${name}: ${value}\r\n`)
        .join("");
      socket.write(
        `GET ${path} HTTP/1.1\r\nHost: ${hostHeader}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n${extra}\r\n`,
      );
    });
  });
}

interface Registration {
  id?: string;
  pid?: number;
  version?: string;
  url?: string;
  password?: string;
}

function readRegistration(path: string): Registration | undefined {
  const parsed = readJsonFile(path);
  if (typeof parsed !== "object" || parsed === null) return undefined;
  return parsed;
}

function basic(password: string): Record<string, string> {
  return { authorization: `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}` };
}

function parseJson(body: string): unknown {
  try {
    return JSON.parse(body) as unknown;
  } catch {
    // Non-JSON bodies fail the caller's shape checks with the body excerpt.
    return undefined;
  }
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    // ESRCH (no such process) is the only failure this probe can reliably report here.
    return false;
  }
}

function excerpt(text: string, max = 160): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

function samePath(a: string, b: string): boolean {
  const real = (path: string) => {
    try {
      return realpathSync(path);
    } catch {
      // A missing path compares lexically; the check reports it as inactive or mismatched.
      return resolve(path);
    }
  };
  return real(a) === real(b);
}

function instanceRegistrationPath(options: ChecksOptions): string {
  return join(options.root, "opencode/state/opencode/service.json");
}

function instanceAuth(options: ChecksOptions): {
  reg?: Registration;
  headers?: Record<string, string>;
  basePort?: number;
} {
  const reg = readRegistration(instanceRegistrationPath(options));
  if (!reg?.password) return { reg };
  let port: number | undefined;
  try {
    port = reg.url ? Number(new URL(reg.url).port) : undefined;
  } catch {
    // A malformed registration URL fails the registration check with its raw contents.
    port = undefined;
  }
  return { reg, headers: basic(reg.password), basePort: port };
}

async function checkInstanceRegistered(options: ChecksOptions): Promise<CheckResult> {
  const name = "instance-registered";
  const file = instanceRegistrationPath(options);
  const reg = readRegistration(file);
  if (!reg) return { name, ok: false, detail: `no registration at ${file}` };
  const problems: string[] = [];
  try {
    if ((statSync(file).mode & 0o077) !== 0) problems.push("registration is not private (0600)");
  } catch {
    // Missing files are reported above through readRegistration.
  }
  if (typeof reg.pid !== "number" || !isPidAlive(reg.pid))
    problems.push(`registered pid ${String(reg.pid)} is not running`);
  let url: URL | undefined;
  try {
    url = new URL(String(reg.url));
  } catch {
    // Reported as a malformed URL below.
  }
  if (
    !url ||
    url.protocol !== "http:" ||
    url.hostname !== "127.0.0.1" ||
    Number(url.port) !== options.instancePort
  ) {
    problems.push(`url ${String(reg.url)} is not http://127.0.0.1:${options.instancePort}`);
  }
  if (!reg.password) problems.push("registration has no password");
  if (reg.password && !problems.length) {
    const infoProblem = await instanceInfoProblem(options, reg);
    if (infoProblem) problems.push(infoProblem);
  }
  return {
    name,
    ok: problems.length === 0,
    detail: problems.length
      ? problems.join("; ")
      : `registration under ${join(options.root, "opencode/state")} (pid ${reg.pid}, ${reg.url}, ${String(reg.version)})`,
  };
}

/** Rows of a top-level array or { data: [...] } page; undefined for any other shape. */
function pageRows(value: unknown): unknown[] | undefined {
  if (Array.isArray(value)) return value;
  if (isRecord(value) && Array.isArray(value.data)) return value.data;
  return undefined;
}

function rowsOf(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (isRecord(value) && Array.isArray(value.data)) return value.data;
  return [];
}

async function instanceInfoProblem(
  options: ChecksOptions,
  reg: Registration,
): Promise<string | undefined> {
  try {
    const info = await request({
      port: options.instancePort,
      path: "/api/info",
      headers: basic(reg.password ?? ""),
    });
    const body = parseJson(info.body);
    if (info.status !== 200) return `/api/info returned ${info.status}`;
    if (!isRecord(body) || body.pid !== reg.pid || String(body.version) !== String(reg.version)) {
      const pid = isRecord(body) ? body.pid : "?";
      const version = isRecord(body) ? body.version : "?";
      return `/api/info identity mismatch (pid ${String(pid)}, version ${String(version)})`;
    }
    return undefined;
  } catch (error) {
    return `/api/info unreachable: ${errorMessage(error)}`;
  }
}

interface PluginRow {
  id?: string;
  state?: { status?: string };
  source?: { type?: string; path?: string };
}

function pluginRow(value: unknown): PluginRow {
  const row = isRecord(value) ? value : {};
  const state = isRecord(row.state) ? row.state : {};
  const source = isRecord(row.source) ? row.source : {};
  return {
    ...(typeof row.id === "string" ? { id: row.id } : {}),
    state: typeof state.status === "string" ? { status: state.status } : {},
    source: {
      ...(typeof source.type === "string" ? { type: source.type } : {}),
      ...(typeof source.path === "string" ? { path: source.path } : {}),
    },
  };
}

function pluginProblems(rows: PluginRow[], options: ChecksOptions): string[] {
  const problems: string[] = [];
  const wanted: Array<{ id: string; expected: string }> = [
    { id: "opencode-improved", expected: options.ocPlugin },
    { id: "trustme", expected: join(options.checkout, "trustme/opencode-plugin") },
  ];
  const others = rows
    .filter((row) => typeof row.id === "string" && !row.id.startsWith("opencode."))
    .map(
      (row) =>
        `${row.id} (${row.state?.status ?? "?"}, ${row.source?.type === "local" ? row.source.path : (row.source?.type ?? "?")})`,
    );
  for (const want of wanted) {
    const row = rows.find((entry) => entry.id === want.id);
    if (!row) {
      problems.push(`${want.id} missing; loaded: ${others.join(", ") || "none"}`);
      continue;
    }
    if (row.state?.status !== "active")
      problems.push(`${want.id} is ${row.state?.status ?? "not active"}`);
    if (row.source?.type !== "local" || !row.source.path)
      problems.push(`${want.id} is not a local plugin (${row.source?.type ?? "?"})`);
    else if (!samePath(row.source.path, want.expected))
      problems.push(`${want.id} loads from ${row.source.path}, expected ${want.expected}`);
  }
  return problems;
}

/**
 * OpenCode loads a folder lazily: until its Location has loaded (1–6 s after the instance starts), `/api/plugin`
 * and `/api/model` answer 200 with partial rows. opencode-improved's row means it has. Returns the problem when
 * it doesn't load in time.
 */
async function awaitFolder(
  options: ChecksOptions,
  headers: Record<string, string>,
  directory: string,
): Promise<string | undefined> {
  try {
    await awaitLocationPlugins({
      base: new URL(`http://127.0.0.1:${options.instancePort}/`),
      headers,
      directory,
    });
    return undefined;
  } catch (error) {
    if (error instanceof LocationActivationTimeoutError)
      return `opencode-improved did not load in ${directory} within 20 s`;
    throw error;
  }
}

async function checkPluginsActive(options: ChecksOptions): Promise<CheckResult> {
  const name = "plugins-active";
  const { headers } = instanceAuth(options);
  if (!headers) return { name, ok: false, detail: "instance registration has no password" };
  try {
    const home = join(options.root, "home");
    const waiting = await awaitFolder(options, headers, home);
    if (waiting) return { name, ok: false, detail: waiting };
    const query = new URLSearchParams({ "location[directory]": home }).toString();
    const reply = await request({
      port: options.instancePort,
      path: `/api/plugin?${query}`,
      headers,
    });
    if (reply.status !== 200)
      return {
        name,
        ok: false,
        detail: `/api/plugin returned ${reply.status}: ${excerpt(reply.body)}`,
      };
    const parsed = parseJson(reply.body);
    const rows = pageRows(parsed);
    if (!rows)
      return {
        name,
        ok: false,
        detail: `/api/plugin returned an unexpected shape: ${excerpt(reply.body)}`,
      };
    const problems = pluginProblems(rows.map(pluginRow), options);
    return {
      name,
      ok: problems.length === 0,
      detail: problems.length
        ? problems.join("; ")
        : `opencode-improved (${options.ocPlugin}) and trustme (${join(options.checkout, "trustme/opencode-plugin")}) active`,
    };
  } catch (error) {
    return {
      name,
      ok: false,
      detail: `instance unreachable: ${errorMessage(error)}`,
    };
  }
}

interface Listener {
  host: string;
  port: number;
}

function parseListeners(text: string): Listener[] {
  const listeners: Listener[] = [];
  for (const line of text.split("\n")) {
    if (!line.startsWith("n")) continue;
    const addr = line.slice(1).trim();
    const match = /^(.*):(\d+)$/.exec(addr);
    if (!match) continue;
    listeners.push({ host: match[1].replace(/^\[|\]$/g, ""), port: Number(match[2]) });
  }
  return listeners;
}

async function checkNoOwnCcProxyListener(options: ChecksOptions): Promise<CheckResult> {
  const name = "no-own-cc-proxy-listener";
  const { reg } = instanceAuth(options);
  if (typeof reg?.pid !== "number")
    return { name, ok: false, detail: "instance registration has no pid" };
  const problems: string[] = [];
  const lsof = run([
    "/usr/sbin/lsof",
    "-nP",
    "-Fpn",
    "-a",
    "-p",
    String(reg.pid),
    "-iTCP",
    "-sTCP:LISTEN",
  ]);
  if (lsof.code !== 0)
    return {
      name,
      ok: false,
      detail: `lsof for pid ${reg.pid} failed: ${excerpt(lsof.stderr || lsof.stdout)}`,
    };
  const listeners = parseListeners(lsof.stdout);
  if (!listeners.some((entry) => entry.port === options.instancePort)) {
    problems.push(
      `pid ${reg.pid} is not listening on ${options.instancePort} (listeners: ${listeners.map((l) => `${l.host}:${l.port}`).join(", ") || "none"})`,
    );
  }
  for (const listener of listeners) {
    if (listener.port === 7474 || listener.port === 7476)
      problems.push(`instance listens on cc-proxy's pool port ${listener.port}`);
    if (!["127.0.0.1", "::1", "localhost"].includes(listener.host))
      problems.push(`listener ${listener.host}:${listener.port} is not loopback`);
  }
  // opencode-improved starts one in-process loopback relay (ephemeral port, cc-proxy auth errors) for its
  // own Claude children when the pool is remote; any other extra listener is a cc-proxy (pool) of its own.
  const extras = listeners.filter((entry) => entry.port !== options.instancePort);
  const classified = await classifyExtraListeners(extras);
  const relayPorts = classified.relayPorts;
  problems.push(...classified.problems);
  problems.push(...ownCcProxyConfigProblems(options));
  const ports = listeners.map((l) => `${l.host}:${l.port}`).join(", ") || "none";
  if (problems.length) return { name, ok: false, detail: problems.join("; ") };
  const relay = relayPorts.length ? ` (in-process relay ${relayPorts.join(", ")})` : "";
  return {
    name,
    ok: true,
    detail: `instance pid ${reg.pid} listeners [${ports}]${relay}; remotePool ${remotePoolUrl(options)}; owner 0`,
  };
}

function ownCcProxyConfigProblems(options: ChecksOptions): string[] {
  const problems: string[] = [];
  const plist = join(options.root, "launchd", `${INSTANCE_LABEL}.plist`);
  const marker = "<key>OPENCODE_IMPROVED_CC_PROXY_OWNER</key><string>0</string>";
  if (!existsSync(plist)) problems.push(`missing ${plist}`);
  else if (!readFileSync(plist, "utf8").includes(marker))
    problems.push("instance plist does not set OPENCODE_IMPROVED_CC_PROXY_OWNER=0");
  if (remotePoolUrl(options) === undefined)
    problems.push("cc-proxy/config.json has no remotePool.url");
  return problems;
}

function remotePoolUrl(options: ChecksOptions): string | undefined {
  const ccConfig = readJsonFile(join(options.root, "cc-proxy/config.json"));
  const url =
    isRecord(ccConfig) && isRecord(ccConfig.remotePool) ? ccConfig.remotePool.url : undefined;
  return typeof url === "string" ? url : undefined;
}

async function classifyExtraListeners(
  extras: Listener[],
): Promise<{ relayPorts: number[]; problems: string[] }> {
  const relayPorts: number[] = [];
  const problems: string[] = [];
  for (const extra of extras) {
    let isRelay = false;
    try {
      const probe = await request({ port: extra.port, path: "/", timeoutMs: 2000 });
      isRelay = probe.status === 401 && /cc-proxy/.test(probe.body);
    } catch {
      // An unresponsive extra listener is not proven to be the in-process relay.
      isRelay = false;
    }
    if (isRelay) relayPorts.push(extra.port);
    else
      problems.push(
        `extra listener ${extra.host}:${extra.port} is not opencode-improved's in-process relay (a cc-proxy of its own?)`,
      );
  }
  return { relayPorts, problems };
}

function messageId(): string {
  const time = Date.now().toString(16).padStart(12, "0");
  const chars = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
  const random = Array.from(
    crypto.getRandomValues(new Uint8Array(14)),
    (byte) => chars[byte % 62],
  ).join("");
  return `msg_${time}${random}`;
}

function modelAvailable(models: unknown, id: string): { ok: boolean; available: string[] } {
  const rows = rowsOf(models);
  const claude = rows.filter(
    (entry): entry is Record<string, unknown> =>
      isRecord(entry) &&
      entry.providerID === "claude-agent" &&
      entry.status !== "deprecated" &&
      entry.enabled !== false,
  );
  return {
    ok: claude.some((entry) => entry.id === id),
    available: claude.map((entry) => String(entry.id)),
  };
}

function assistantText(context: unknown): { text: string; provider?: string } {
  const rows = rowsOf(context);
  const texts: string[] = [];
  let provider: string | undefined;
  for (const row of rows) {
    if (!isRecord(row) || row.type !== "assistant" || !Array.isArray(row.content)) continue;
    if (isRecord(row.model) && typeof row.model.providerID === "string")
      provider = row.model.providerID;
    for (const part of row.content) {
      if (isRecord(part) && part.type === "text" && typeof part.text === "string")
        texts.push(part.text);
    }
  }
  return { text: texts.join("\n").trim(), provider };
}

interface TurnResult {
  ok: boolean;
  detail: string;
}

/** Why the turn's model can't run in `dir`, once the folder has loaded: until then `/api/model` lists only part. */
async function modelProblem(
  options: ChecksOptions,
  headers: Record<string, string>,
  dir: string,
): Promise<string | undefined> {
  const waiting = await awaitFolder(options, headers, dir);
  if (waiting) return waiting;
  const query = new URLSearchParams({ "location[directory]": dir }).toString();
  const models = await request({
    port: options.instancePort,
    path: `/api/model?${query}`,
    headers,
  });
  if (models.status !== 200) return `/api/model returned ${models.status}: ${excerpt(models.body)}`;
  const availability = modelAvailable(parseJson(models.body), options.model);
  if (availability.ok) return undefined;
  return `claude-agent/${options.model} is not an enabled model (available: ${availability.available.join(", ") || "none"})`;
}

async function runClaudeTurn(
  options: ChecksOptions,
  headers: Record<string, string>,
): Promise<TurnResult> {
  // The scratch session lives in <root>/home, the instance's home.
  const dir = options.acceptDir;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const problem = await modelProblem(options, headers, dir);
  if (problem) return { ok: false, detail: problem };
  const created = await createTurnSession(options, headers, dir);
  if (!created.ok) return created;
  const sessionID = created.sessionID;
  let result: TurnResult;
  try {
    const switched = await request({
      port: options.instancePort,
      path: `/api/session/${encodeURIComponent(sessionID)}/model`,
      method: "POST",
      headers,
      body: JSON.stringify({ model: { providerID: "claude-agent", id: options.model } }),
    });
    if (switched.status !== 204 && switched.status !== 200) {
      return {
        ok: false,
        detail: `session ${sessionID}: model switch returned ${switched.status}: ${excerpt(switched.body)}`,
      };
    }
    const prompt = await request({
      port: options.instancePort,
      path: `/api/session/${encodeURIComponent(sessionID)}/prompt`,
      method: "POST",
      headers,
      body: JSON.stringify({
        id: messageId(),
        text: "Acceptance check. Reply with exactly: TRUSTME-OK",
      }),
    });
    if (prompt.status !== 200)
      return {
        ok: false,
        detail: `session ${sessionID}: prompt returned ${prompt.status}: ${excerpt(prompt.body)}`,
      };
    try {
      const waited = await request({
        port: options.instancePort,
        path: `/api/experimental/session/${encodeURIComponent(sessionID)}/wait`,
        method: "POST",
        headers,
        timeoutMs: options.turnTimeoutMs,
      });
      if (waited.status !== 204 && waited.status !== 200) {
        return {
          ok: false,
          detail: `session ${sessionID}: wait returned ${waited.status}: ${excerpt(waited.body)}`,
        };
      }
    } catch (error) {
      return {
        ok: false,
        detail: `session ${sessionID}: turn did not finish: ${errorMessage(error)}`,
      };
    }
    const context = await request({
      port: options.instancePort,
      path: `/api/session/${encodeURIComponent(sessionID)}/context`,
      headers,
    });
    if (context.status !== 200)
      return { ok: false, detail: `session ${sessionID}: context returned ${context.status}` };
    const reply = assistantText(parseJson(context.body));
    const outcome = await sessionOutcome(options, headers, sessionID);
    if (!reply.text)
      result = {
        ok: false,
        detail: `session ${sessionID}: no assistant text after the turn (outcome ${String(outcome)})`,
      };
    else if (outcome === "failed" || outcome === "interrupted")
      result = { ok: false, detail: `session ${sessionID}: outcome ${outcome}` };
    else if (reply.provider !== undefined && reply.provider !== "claude-agent")
      result = {
        ok: false,
        detail: `session ${sessionID}: answered by provider ${reply.provider}, not claude-agent`,
      };
    else
      result = {
        ok: true,
        detail: `session ${sessionID}: claude-agent/${options.model} replied "${excerpt(reply.text, 60)}" (outcome ${String(outcome)})`,
      };
  } finally {
    if (!options.keepSession) {
      try {
        await request({
          port: options.instancePort,
          path: `/api/session/${encodeURIComponent(sessionID)}`,
          method: "DELETE",
          headers,
        });
      } catch {
        // The check result stands even if the scratch session could not be deleted; the session id is in the detail.
      }
    }
  }
  return result;
}

async function createTurnSession(
  options: ChecksOptions,
  headers: Record<string, string>,
  dir: string,
): Promise<{ ok: true; sessionID: string } | { ok: false; detail: string }> {
  const created = await request({
    port: options.instancePort,
    path: "/api/session",
    method: "POST",
    headers,
    body: JSON.stringify({ location: { directory: dir }, title: "Acceptance check" }),
  });
  const body = parseJson(created.body);
  const data = isRecord(body) && isRecord(body.data) ? body.data : undefined;
  const sessionID = created.status === 200 || created.status === 201 ? data?.id : undefined;
  if (typeof sessionID !== "string") {
    return {
      ok: false,
      detail: `POST /api/session returned ${created.status}: ${excerpt(created.body)}`,
    };
  }
  return { ok: true, sessionID };
}

async function sessionOutcome(
  options: ChecksOptions,
  headers: Record<string, string>,
  sessionID: string,
): Promise<string | undefined> {
  const info = await request({
    port: options.instancePort,
    path: `/api/session/${encodeURIComponent(sessionID)}`,
    headers,
  });
  if (info.status !== 200) return undefined;
  const body = parseJson(info.body);
  if (!isRecord(body) || !isRecord(body.data)) return undefined;
  return typeof body.data.outcome === "string" ? body.data.outcome : undefined;
}

async function checkClaudeTurn(options: ChecksOptions): Promise<CheckResult> {
  const name = "claude-turn";
  const { headers } = instanceAuth(options);
  if (!headers) return { name, ok: false, detail: "instance registration has no password" };
  try {
    const turn = await runClaudeTurn(options, headers);
    return { name, ok: turn.ok, detail: turn.detail };
  } catch (error) {
    return {
      name,
      ok: false,
      detail: `instance unreachable: ${errorMessage(error)}`,
    };
  }
}

/**
 * The newest Claude wrapper script that names Trustme's root (oc-plugin's wrapper.ts writes one per process into
 * TMPDIR, beside the coding service's and the tests'): the running instance's, since each start writes a new one.
 */
function trustmeWrapper(
  options: ChecksOptions,
  dir: string,
): { path: string; text: string } | undefined {
  let newest: { path: string; text: string; at: number } | undefined;
  for (const name of existsSync(dir) ? readdirSync(dir) : []) {
    const path = join(dir, name, "claude");
    if (!name.startsWith("oc-cc-proxy-") || !existsSync(path)) continue;
    const text = readFileSync(path, "utf8");
    const at = statSync(path).mtimeMs;
    if (text.includes(`${options.root}/`) && (!newest || at > newest.at))
      newest = { path, text, at };
  }
  return newest;
}

/** Whether the instance's Claude launches run oc-plugin's compiled launcher (trustme/install/launcher.ts). */
export function checkClaudeLauncher(options: ChecksOptions): CheckResult {
  const name = "claude-launcher";
  if (!existsSync(join(options.ocPlugin, "src/accounts/claude/launcher-binary.ts")))
    return { name, ok: true, detail: "this oc-plugin has no compiled launcher" };
  const dir = options.wrapperDir ?? tmpdir();
  const wrapper = trustmeWrapper(options, dir);
  if (!wrapper) return { name, ok: false, detail: `no Claude wrapper of the instance in ${dir}` };
  const choice = /^# launcher: (.*)$/m.exec(wrapper.text)?.[1];
  if (!choice) return { name, ok: false, detail: `${wrapper.path} names no launcher choice` };
  return { name, ok: choice.startsWith("binary "), detail: choice };
}

interface CodingProbe {
  pid?: number;
  registration?: Registration;
}

function readCoding(options: ChecksOptions): CodingProbe {
  const registration = readRegistration(options.codingRegistration);
  return {
    pid: typeof registration?.pid === "number" ? registration.pid : undefined,
    registration,
  };
}

async function checkCodingPidUnchanged(
  options: ChecksOptions,
  baseline: CodingProbe,
): Promise<CheckResult> {
  const name = "coding-pid-unchanged";
  const before = baseline.pid;
  if (before === undefined)
    return { name, ok: false, detail: `no coding registration at ${options.codingRegistration}` };
  const after = readCoding(options);
  const problems: string[] = [];
  if (after.pid !== before)
    problems.push(`coding registration PID changed: ${before} -> ${String(after.pid)}`);
  if (options.expectedCodingPid !== undefined && before !== options.expectedCodingPid) {
    problems.push(`coding PID is ${before}, expected ${options.expectedCodingPid}`);
  }
  if (!isPidAlive(before)) problems.push(`coding PID ${before} is not running`);
  const reg = after.registration;
  if (reg?.url && reg.password) {
    try {
      const url = new URL(reg.url);
      const info = await request({
        port: Number(url.port || 80),
        path: "/api/info",
        headers: basic(reg.password),
      });
      const body = parseJson(info.body);
      if (info.status === 200 && isRecord(body) && body.pid !== before)
        problems.push(`coding /api/info answers as pid ${String(body.pid)}, not ${before}`);
    } catch (error) {
      problems.push(`coding service unreachable: ${errorMessage(error)}`);
    }
  }
  return {
    name,
    ok: problems.length === 0,
    detail: problems.length
      ? problems.join("; ")
      : `coding service PID ${before} unchanged through the checks`,
  };
}

async function checkDaemonLocally(options: ChecksOptions): Promise<CheckResult> {
  const name = "daemon-answers-locally";
  const problems: string[] = [];
  try {
    const health = await request({ port: options.daemonPort, path: "/api/health" });
    const body = parseJson(health.body);
    if (health.status !== 200 || !isRecord(body) || body.status !== "ok") {
      problems.push(`/api/health returned ${health.status}: ${excerpt(health.body)}`);
    }
  } catch (error) {
    problems.push(`/api/health unreachable: ${errorMessage(error)}`);
  }
  let password: string | undefined;
  if (existsSync(options.daemonPasswordFile))
    password = readFileSync(options.daemonPasswordFile, "utf8").trim() || undefined;
  if (!password) problems.push(`missing daemon password file ${options.daemonPasswordFile}`);
  else {
    try {
      const status = await request({
        port: options.daemonPort,
        path: "/api/status",
        headers: { authorization: `Bearer ${password}` },
      });
      const body = parseJson(status.body);
      if (
        status.status !== 200 ||
        !isRecord(body) ||
        typeof body.serverId !== "string" ||
        typeof body.listen !== "string" ||
        !body.listen.includes(`:${options.daemonPort}`)
      ) {
        problems.push(`/api/status returned ${status.status}: ${excerpt(status.body)}`);
      }
    } catch (error) {
      problems.push(`/api/status unreachable: ${errorMessage(error)}`);
    }
  }
  return {
    name,
    ok: problems.length === 0,
    detail: problems.length
      ? problems.join("; ")
      : `127.0.0.1:${options.daemonPort} /api/health ok, /api/status ok`,
  };
}

async function checkTunnelHostWithoutJwt(options: ChecksOptions): Promise<CheckResult> {
  const name = "tunnel-host-no-jwt-403";
  const paths = ["/trustme/bootstrap.json", "/"];
  const statuses: string[] = [];
  const problems: string[] = [];
  for (const path of paths) {
    try {
      const reply = await request({ port: options.daemonPort, path, hostHeader: options.hostname });
      statuses.push(`${path} ${reply.status}`);
      if (reply.status !== 403)
        problems.push(
          `${path} without a JWT on ${options.hostname} returned ${reply.status}, want 403`,
        );
    } catch (error) {
      problems.push(`${path}: ${errorMessage(error)}`);
    }
  }
  return {
    name,
    ok: problems.length === 0,
    detail: problems.length ? problems.join("; ") : statuses.join(", "),
  };
}

interface RefusalProbe {
  label: string;
  status: number;
  want: number;
}

async function checkTunnelPlainRoutesRefused(options: ChecksOptions): Promise<CheckResult> {
  const name = "tunnel-plain-routes-refused";
  const probes: RefusalProbe[] = [];
  let password: string | undefined;
  if (existsSync(options.daemonPasswordFile))
    password = readFileSync(options.daemonPasswordFile, "utf8").trim() || undefined;
  const attempts: Array<{ label: string; run: () => Promise<number> }> = [
    {
      label: "GET /api/health",
      run: async () =>
        (
          await request({
            port: options.daemonPort,
            path: "/api/health",
            hostHeader: options.hostname,
            headers: password ? { authorization: `Bearer ${password}` } : {},
          })
        ).status,
    },
    {
      label: "GET /api/status",
      run: async () =>
        (
          await request({
            port: options.daemonPort,
            path: "/api/status",
            hostHeader: options.hostname,
            headers: password ? { authorization: `Bearer ${password}` } : {},
          })
        ).status,
    },
    {
      label: "GET /api/files/download",
      run: async () =>
        (
          await request({
            port: options.daemonPort,
            path: "/api/files/download?token=x",
            hostHeader: options.hostname,
          })
        ).status,
    },
    {
      label: "WS /ws upgrade",
      run: () => upgradeStatus(options.daemonPort, "/ws", options.hostname),
    },
  ];
  if (options.jwt) {
    const jwt = { "cf-access-jwt-assertion": options.jwt };
    attempts.push({
      label: "GET /api/health with JWT",
      run: async () =>
        (
          await request({
            port: options.daemonPort,
            path: "/api/health",
            hostHeader: options.hostname,
            headers: jwt,
          })
        ).status,
    });
    attempts.push({
      label: "WS /ws upgrade with JWT",
      run: () => upgradeStatus(options.daemonPort, "/ws", options.hostname, jwt),
    });
  }
  const problems: string[] = [];
  for (const attempt of attempts) {
    try {
      const status = await attempt.run();
      probes.push({ label: attempt.label, status, want: 403 });
      if (status !== 403)
        problems.push(`${attempt.label} on ${options.hostname} returned ${status}, want 403`);
    } catch (error) {
      problems.push(`${attempt.label}: ${errorMessage(error)}`);
    }
  }
  return {
    name,
    ok: problems.length === 0,
    detail: problems.length
      ? problems.join("; ")
      : probes.map((probe) => `${probe.label} ${probe.status}`).join(", "),
  };
}

/**
 * How the bootstrap-and-shell check reaches the daemon as a household member: on loopback with the tunnel
 * `Host` and a JWT, or through Access itself with a service token (Access adds the JWT on the way in; it sets
 * no cookie for service tokens, so there is none to read back).
 */
type MemberRoute =
  | { kind: "jwt"; jwt: string }
  | { kind: "service-token"; url: string; headers: Record<string, string> };

function memberRoute(options: ChecksOptions, env: NodeJS.ProcessEnv): MemberRoute | undefined {
  if (options.jwt) return { kind: "jwt", jwt: options.jwt };
  const clientId = env.CF_ACCESS_CLIENT_ID?.trim();
  const clientSecret = env.CF_ACCESS_CLIENT_SECRET?.trim();
  if (!options.tunnelUrl || !clientId || !clientSecret) return undefined;
  return {
    kind: "service-token",
    url: options.tunnelUrl,
    headers: { "CF-Access-Client-Id": clientId, "CF-Access-Client-Secret": clientSecret },
  };
}

type MemberGet = (path: string) => Promise<HttpReply>;

function memberGet(options: ChecksOptions, route: MemberRoute): MemberGet {
  if (route.kind === "jwt") {
    const headers = { "cf-access-jwt-assertion": route.jwt };
    return (path) =>
      request({ port: options.daemonPort, path, hostHeader: options.hostname, headers });
  }
  return async (path) => {
    const response = await fetch(route.url + path, {
      headers: route.headers,
      redirect: "manual",
      signal: AbortSignal.timeout(15_000),
    });
    return {
      status: response.status,
      headers: Object.fromEntries(response.headers),
      body: await response.text(),
    };
  };
}

interface BootstrapBody {
  serverId: string;
  e2eePublicKey: string;
  daemonVersion: string;
  me: { id: string; name: string };
}

function isBootstrapBody(body: unknown): body is BootstrapBody {
  return (
    isRecord(body) &&
    typeof body.serverId === "string" &&
    typeof body.e2eePublicKey === "string" &&
    body.e2eePublicKey.length > 0 &&
    typeof body.daemonVersion === "string" &&
    isRecord(body.me) &&
    typeof body.me.id === "string" &&
    typeof body.me.name === "string"
  );
}

async function probeBootstrap(get: MemberGet): Promise<{ problem?: string; summary: string }> {
  try {
    const reply = await get("/trustme/bootstrap.json");
    if (reply.status !== 200)
      return {
        problem: `/trustme/bootstrap.json returned ${reply.status}: ${excerpt(reply.body)}`,
        summary: "",
      };
    const body = parseJson(reply.body);
    if (!isBootstrapBody(body))
      return {
        problem: `/trustme/bootstrap.json has an unexpected shape: ${excerpt(reply.body)}`,
        summary: "",
      };
    return {
      summary: `bootstrap serverId=${body.serverId} me=${body.me.id} key present`,
    };
  } catch (error) {
    return {
      problem: `/trustme/bootstrap.json: ${errorMessage(error)}`,
      summary: "",
    };
  }
}

async function probeShell(
  options: ChecksOptions,
  get: MemberGet,
): Promise<{ problem?: string; detail: string }> {
  try {
    const shell = await get("/");
    if (shell.status !== 200)
      return { problem: `/ returned ${shell.status}: ${excerpt(shell.body)}`, detail: "" };
    const type = String(shell.headers["content-type"] ?? "");
    if (!type.includes("text/html"))
      return {
        problem: `/ returned content-type ${type || "(none)"}, want text/html`,
        detail: "",
      };
    if (!/<html/i.test(shell.body))
      return {
        problem: `/ did not return the web shell (${excerpt(shell.body, 80)})`,
        detail: "",
      };
    const indexPath = join(options.webRoot, "index.html");
    if (!existsSync(indexPath)) return { problem: `web shell missing at ${indexPath}`, detail: "" };
    if (shell.body !== readFileSync(indexPath, "utf8"))
      return { problem: `/ does not match ${indexPath}`, detail: "" };
    return { detail: `, / 200 text/html ${Buffer.byteLength(shell.body)} bytes` };
  } catch (error) {
    return { problem: `/: ${errorMessage(error)}`, detail: "" };
  }
}

async function checkBootstrapAndShell(
  options: ChecksOptions,
  route: MemberRoute | undefined,
): Promise<CheckResult> {
  const name = "bootstrap-and-shell-with-jwt";
  if (!route) {
    return {
      name,
      ok: false,
      detail:
        "no valid Access JWT or service token available: pass --jwt-file, or --tunnel-url with CF_ACCESS_CLIENT_ID / CF_ACCESS_CLIENT_SECRET",
    };
  }
  const get = memberGet(options, route);
  const problems: string[] = [];
  let summary = route.kind === "service-token" ? `through ${route.url}: ` : "";
  const bootstrap = await probeBootstrap(get);
  if (bootstrap.problem) problems.push(bootstrap.problem);
  else summary += bootstrap.summary;
  const shell = await probeShell(options, get);
  if (shell.problem) problems.push(shell.problem);
  if (shell.detail) summary += shell.detail;
  return {
    name,
    ok: problems.length === 0,
    detail: problems.length ? problems.join("; ") : summary,
  };
}

/** Runs every check in order; the coding PID baseline is taken before the Claude turn. */
export async function runChecks(
  options: ChecksOptions,
  env: NodeJS.ProcessEnv = process.env,
): Promise<CheckResult[]> {
  const route = memberRoute(options, env);
  const baseline = readCoding(options);
  const results: CheckResult[] = [];
  results.push(await checkInstanceRegistered(options));
  results.push(await checkPluginsActive(options));
  results.push(await checkNoOwnCcProxyListener(options));
  results.push(await checkClaudeTurn(options));
  results.push(checkClaudeLauncher(options));
  results.push(await checkCodingPidUnchanged(options, baseline));
  results.push(await checkDaemonLocally(options));
  results.push(await checkTunnelHostWithoutJwt(options));
  results.push(await checkTunnelPlainRoutesRefused(options));
  results.push(await checkBootstrapAndShell(options, route));
  return results;
}

function jwtPlan(options: ChecksOptions, hasServiceToken: boolean): string {
  if (options.jwt) return "provided";
  if (!options.tunnelUrl) return "not provided (bootstrap-and-shell check will fail)";
  return `service token headers through ${options.tunnelUrl} (${hasServiceToken ? "env set" : "env missing"})`;
}

function dryRunPlan(options: ChecksOptions): string[] {
  const hasServiceToken = Boolean(
    process.env.CF_ACCESS_CLIENT_ID && process.env.CF_ACCESS_CLIENT_SECRET,
  );
  return [
    `checks for root ${options.root} (dry run; no requests are sent)`,
    `instance: http://127.0.0.1:${options.instancePort}, registration ${instanceRegistrationPath(options)}`,
    `plugins: opencode-improved from ${options.ocPlugin}, trustme from ${join(options.checkout, "trustme/opencode-plugin")}`,
    `daemon: http://127.0.0.1:${options.daemonPort}, tunnel host ${options.hostname}, password file ${options.daemonPasswordFile}`,
    `coding service: registration ${options.codingRegistration}${options.expectedCodingPid !== undefined ? `, expected PID ${options.expectedCodingPid}` : ""}`,
    `claude turn: claude-agent/${options.model} in ${options.acceptDir}, timeout ${options.turnTimeoutMs} ms, ${options.keepSession ? "session kept" : "scratch session deleted"}`,
    `web shell: ${options.webRoot}`,
    `access JWT: ${jwtPlan(options, hasServiceToken)}`,
    "checks: instance-registered, plugins-active, no-own-cc-proxy-listener, claude-turn, claude-launcher, coding-pid-unchanged, daemon-answers-locally, tunnel-host-no-jwt-403, tunnel-plain-routes-refused, bootstrap-and-shell-with-jwt",
  ];
}

function reportDryRun(options: ChecksOptions, wantJson: boolean): void {
  if (wantJson) {
    log(
      JSON.stringify(
        { ...options, dryRun: true, jwt: options.jwt ? "<redacted>" : undefined },
        null,
        2,
      ),
    );
    return;
  }
  for (const line of dryRunPlan(options)) log(`[dry-run] ${line}`);
}

function reportChecks(checks: CheckResult[], wantJson: boolean): void {
  if (wantJson) {
    log(JSON.stringify({ ok: checks.every((entry) => entry.ok), checks }, null, 2));
    return;
  }
  for (const entry of checks) log(`${entry.ok ? "PASS" : "FAIL"} ${entry.name}: ${entry.detail}`);
  log(`${checks.filter((entry) => entry.ok).length}/${checks.length} checks passed`);
}

if (import.meta.main) {
  const home = homeDir();
  const wantJson = process.argv.includes("--json");
  try {
    const options = parseChecksArgs(process.argv.slice(2), home, process.env);
    if (options.dryRun) {
      reportDryRun(options, wantJson);
      process.exit(EXIT_OK);
    }
    const checks = await runChecks(options);
    reportChecks(checks, wantJson);
    process.exit(checks.every((entry) => entry.ok) ? EXIT_OK : EXIT_FAIL);
  } catch (error) {
    if (error instanceof UsageError) {
      fail(error.message);
      process.exit(EXIT_USAGE);
    }
    fail(`checks: ${errorMessage(error)}`);
    process.exit(EXIT_FAIL);
  }
}
