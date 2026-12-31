// Reads <instance config dir>/trustme-agents.json at setup and turns each valid entry into an OpenCode Agent
// (INTERFACES.md §9). Invalid entries are skipped with a logged reason; the base trustme Agent stays.
import { existsSync, readFileSync, watch } from "node:fs";
import { basename, dirname, join } from "node:path";
import { isRecord } from "../record";
import { TRUSTME_AGENT } from "./base";

export type PermissionEffect = "allow" | "deny" | "ask";
export interface TrustmePermission {
  action: string;
  resource: string;
  effect: PermissionEffect;
}

export interface ModelRef {
  providerID: string;
  id: string;
  variant?: string;
}

export interface TrustmeAgentEntry {
  directory: string;
  id: string;
  name: string;
  model: ModelRef;
  modelString: string;
  instructions: string;
  permissions: TrustmePermission[];
  browser: boolean;
  google: { gmail: boolean; calendar: boolean; person?: string };
  messageAgents: string[];
}

export interface TrustmeAgentDraft {
  name: string;
  mode: string;
  model?: ModelRef | null;
  instructions?: string | { selected: string; unselected: string };
  description?: string;
  permissions: TrustmePermission[];
}

export interface TrustmeAgentEditor {
  list(): readonly { readonly id: string }[];
  update(id: string, update: (agent: TrustmeAgentDraft) => void): void;
}

export interface ReaderOptions {
  file?: string;
  env?: NodeJS.ProcessEnv;
  log?: (message: string) => void;
}

/** The instance config dir Trustme sets as OPENCODE_CONFIG_DIR (or XDG_CONFIG_HOME/opencode), as a file path. */
export function trustmeAgentsPath(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const dir =
    env.OPENCODE_CONFIG_DIR ??
    (env.XDG_CONFIG_HOME ? join(env.XDG_CONFIG_HOME, "opencode") : undefined);
  return dir ? join(dir, "trustme-agents.json") : undefined;
}

export function parseModelRef(value: unknown): ModelRef | string {
  if (typeof value !== "string" || value.length === 0) return "model must be a non-empty string";
  if (/\s/.test(value)) return "model contains whitespace";
  const slash = value.indexOf("/");
  if (slash <= 0 || slash === value.length - 1) return "model must be provider/model[#variant]";
  const providerID = value.slice(0, slash);
  const rest = value.slice(slash + 1);
  const hash = rest.indexOf("#");
  const id = hash >= 0 ? rest.slice(0, hash) : rest;
  const variant = hash >= 0 ? rest.slice(hash + 1) : undefined;
  if (!id) return "model has no model id";
  if (hash >= 0 && !variant) return "model has an empty variant";
  if (hash >= 0 && variant && variant.includes("#")) return "model has more than one variant";
  return variant ? { providerID, id, variant } : { providerID, id };
}

function parsePermissions(value: unknown): TrustmePermission[] | string {
  if (!Array.isArray(value)) return "permissions must be an array";
  const rules: TrustmePermission[] = [];
  for (const [index, item] of value.entries()) {
    if (!isRecord(item)) return `permissions[${index}] must be an object`;
    const { action, resource, effect } = item;
    if (typeof action !== "string" || !action)
      return `permissions[${index}].action must be a string`;
    if (typeof resource !== "string" || !resource)
      return `permissions[${index}].resource must be a string`;
    if (effect !== "allow" && effect !== "deny" && effect !== "ask")
      return `permissions[${index}].effect must be allow, deny or ask`;
    rules.push({ action, resource, effect });
  }
  return rules;
}

function parseGoogle(
  value: unknown,
): { gmail: boolean; calendar: boolean; person?: string } | string {
  if (value === undefined) return { gmail: false, calendar: false };
  if (!isRecord(value)) return "google must be an object";
  const gmail = value.gmail ?? false;
  const calendar = value.calendar ?? false;
  if (typeof gmail !== "boolean") return "google.gmail must be boolean";
  if (typeof calendar !== "boolean") return "google.calendar must be boolean";
  const person = value.person;
  if (person !== undefined && (typeof person !== "string" || !/^[a-z0-9-]{1,32}$/.test(person)))
    return "google.person must be a person id";
  return { gmail, calendar, ...(person === undefined ? {} : { person }) };
}

function parseMessageAgents(value: unknown): string[] | string {
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.every((item): item is string => typeof item === "string"))
    return "messageAgents must be an array of strings";
  return [...value];
}

function parseEntry(directory: string, value: unknown): TrustmeAgentEntry | string {
  if (!directory.startsWith("/")) return "directory key must be an absolute path";
  if (!isRecord(value)) return "entry must be an object";
  const { id, name, model, instructions, permissions, browser, google, messageAgents } = value;
  if (typeof id !== "string" || !/^[a-z0-9-]{1,48}$/.test(id))
    return "id must match [a-z0-9-]{1,48}";
  const folder = basename(directory.replace(/\/+$/, ""));
  if (folder !== id)
    return `id ${JSON.stringify(id)} does not match folder name ${JSON.stringify(folder)}`;
  if (typeof name !== "string" || !name.trim()) return "name must be a non-empty string";
  if (typeof model !== "string") return "model must be a non-empty string";
  const modelRef = parseModelRef(model);
  if (typeof modelRef === "string") return modelRef;
  if (typeof instructions !== "string") return "instructions must be a string";
  const rules = parsePermissions(permissions);
  if (typeof rules === "string") return rules;
  if (browser !== undefined && typeof browser !== "boolean") return "browser must be boolean";
  const googleSettings = parseGoogle(google);
  if (typeof googleSettings === "string") return googleSettings;
  const targets = parseMessageAgents(messageAgents);
  if (typeof targets === "string") return targets;
  return {
    directory,
    id,
    name,
    model: modelRef,
    modelString: model,
    instructions,
    permissions: rules,
    browser: browser === true,
    google: googleSettings,
    messageAgents: targets,
  };
}

/** Parse trustme-agents.json's text; invalid entries are logged and skipped. */
export function parseTrustmeAgents(
  text: string,
  log: (message: string) => void = () => undefined,
): TrustmeAgentEntry[] {
  let root: unknown;
  try {
    root = JSON.parse(text);
  } catch (error) {
    log(
      `trustme plugin: trustme-agents.json is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
    return [];
  }
  if (!isRecord(root) || !isRecord(root.agents)) {
    log("trustme plugin: trustme-agents.json must have an agents object");
    return [];
  }
  const entries: TrustmeAgentEntry[] = [];
  const seen = new Set<string>();
  for (const [directory, value] of Object.entries(root.agents)) {
    const parsed = parseEntry(directory, value);
    if (typeof parsed === "string") {
      log(`trustme plugin: skipping ${directory}: ${parsed}`);
      continue;
    }
    if (seen.has(parsed.id)) {
      log(`trustme plugin: skipping ${directory}: duplicate agent id ${parsed.id}`);
      continue;
    }
    seen.add(parsed.id);
    entries.push(parsed);
  }
  return entries;
}

export function readTrustmeAgents(
  file: string,
  log: (message: string) => void = () => undefined,
): TrustmeAgentEntry[] {
  if (!existsSync(file)) return [];
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    log(
      `trustme plugin: could not read ${file}: ${error instanceof Error ? error.message : String(error)}`,
    );
    return [];
  }
  return parseTrustmeAgents(text, log);
}

/**
 * The rule every agent is stored with (trustme/daemon/agent-tools.ts), so a build without agent computers never runs a
 * command on the host. Where the sandbox runs commands in the agent's computer and gates the shell (src/sandbox), it is
 * lifted.
 */
const storedShellDeny = (rule: TrustmePermission) =>
  rule.action === "shell" && rule.resource === "*" && rule.effect === "deny";

/**
 * Register every valid entry in trustme-agents.json into the OpenCode Agent editor. `computers`: the sandbox is on, so
 * the stored "shell denied" rule is lifted. `folderAgent`: the agent whose folder this is. What its rules deny holds for
 * every other Agent there too (`trustme`, a `general` subagent), or a subagent would get what the settings turned off.
 */
export function registerTrustmeAgents(
  editor: TrustmeAgentEditor,
  options: ReaderOptions & { computers?: boolean; folderAgent?: string | undefined } = {},
): void {
  const log = options.log ?? ((message: string) => console.warn(message));
  const file = options.file ?? trustmeAgentsPath(options.env);
  if (!file) return;
  let denied: TrustmePermission[] = [];
  for (const entry of readTrustmeAgents(file, log)) {
    const permissions = entry.permissions.filter(
      (rule) => !(options.computers && storedShellDeny(rule)),
    );
    if (entry.id === options.folderAgent)
      denied = permissions.filter((rule) => rule.effect === "deny");
    editor.update(entry.id, (agent) => {
      agent.name = entry.name;
      agent.mode = "primary";
      agent.model = entry.model;
      agent.instructions = `${TRUSTME_AGENT.instructions}\n\n${entry.instructions}`;
      agent.permissions = permissions;
    });
  }
  for (const { id } of editor.list())
    if (id !== options.folderAgent)
      editor.update(id, (agent) => {
        agent.permissions.push(...structuredClone(denied));
      });
}

/**
 * Calls `reload` (OpenCode's `ctx.agent.reload()`, which runs the agent transform again) whenever
 * trustme-agents.json changes, so a model, instructions or tools edit made in the app applies to the next turn without
 * restarting the instance. The folder is watched, not the file: the daemon replaces the file by renaming a temp file
 * over it. Bursts of events become one reload. Returns the function that stops watching.
 */
export function watchTrustmeAgents(
  reload: () => Promise<void>,
  options: ReaderOptions & { delayMs?: number } = {},
): () => void {
  const log = options.log ?? ((message: string) => console.warn(message));
  const file = options.file ?? trustmeAgentsPath(options.env);
  if (!file || !existsSync(dirname(file))) return () => undefined;
  const name = basename(file);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const run = () => {
    timer = undefined;
    reload().catch((error: unknown) =>
      log(
        `trustme plugin: reloading agents failed: ${error instanceof Error ? error.message : String(error)}`,
      ),
    );
  };
  const watcher = watch(dirname(file), (_event, changed) => {
    if (changed !== null && changed !== name) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(run, options.delayMs ?? 100);
  });
  watcher.on("error", (error) => log(`trustme plugin: watching ${file} failed: ${error.message}`));
  return () => {
    if (timer) clearTimeout(timer);
    watcher.close();
  };
}
