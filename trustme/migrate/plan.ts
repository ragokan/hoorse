// The read-only side of the Trustme migration: reads the snapshot database, the old folders and the host config,
// and returns the complete idempotent plan without writing anything.
import { Database } from "bun:sqlite";
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";
import { hasLucideIcon } from "./icons";

export type PermissionEffect = "allow" | "deny" | "ask";
export interface PermissionRule {
  action: string;
  resource: string;
  effect: PermissionEffect;
}

export interface AgentTools {
  bash?: boolean;
  browser?: { enabled?: boolean };
  web?: boolean;
  google?: { gmail?: boolean; calendar?: boolean };
  codeMode?: boolean;
  imageGeneration?: boolean;
  agents?: string[];
}

export interface AgentAppearance {
  color?: string;
  icon?: { kind?: string; name?: string };
}

export interface HostConfig {
  /**
   * Per-agent privacy, keyed by old slug. Every agent belongs to its creator (its first old owner); a private one stays
   * shared with its other old owners, any other starts shared with no one.
   */
  private?: Record<string, boolean>;
  /** Owners by old slug (new person ids), for agents whose creator shouldn't own them (a test account's). */
  owners?: Record<string, string>;
}

export interface AgentRow {
  id: string;
  slug: string;
  name: string;
  avatar: string | null;
  owner_ids: string;
  model: string;
  engine: string;
  tools_json: string;
  permission_mode: string;
  compact_window: number;
  max_subagents: number;
  appearance_json: string | null;
  effort: string;
  google_confirms_by: string | null;
  archived_at: number | null;
}

export interface UserRow {
  id: string;
  email: string | null;
  common_name: string | null;
  name: string;
  role: string;
  avatar: string | null;
}

export interface ScheduleRow {
  id: string;
  agent_id: string;
  name: string;
  prompt: string;
  spec_json: string;
  timezone: string;
  active: number;
  missed_policy: string;
  limit_policy: string;
  run_in: string;
  created_by: string;
  temporary: number;
  expires_at: number | null;
  acting_user_id: string | null;
  source_thread_id: string | null;
  revision: number;
  agent_constrained: number;
  interval_anchor_at: number;
}

export interface InstructionRow {
  user_id: string;
  revision: number;
  body: string;
}

export interface PersonEntry {
  id: string;
  name: string;
  email?: string;
  avatar?: string;
  serviceTokens?: string[];
}

export interface PeoplePlan {
  data: {
    access: { team: string; aud: string[] };
    local: string;
    people: PersonEntry[];
  };
  avatars: Array<{ personId: string; source: string; target: string; relative: string }>;
  instructions: Array<{ personId: string; revision: number; body: string }>;
  notes: string[];
}

export interface FolderStats {
  files: number;
  dirs: number;
  bytes: number;
  memoryFiles: number;
  memoryEntries: number;
}

export interface AgentPlan {
  slug: string;
  id: string;
  name: string;
  sourceDir: string;
  dir: string;
  model: string;
  instructions: string;
  permissions: PermissionRule[];
  browser: boolean;
  google: { gmail: boolean; calendar: boolean; person?: string };
  messageAgents: string[];
  private: boolean;
  owner: string;
  sharedWith: string[];
  icon: string;
  color: string;
  oldModel: string;
  oldEngine: string;
  effort: string;
  stats: FolderStats;
  unmapped: string[];
}

export interface AutomationPlan {
  agent: string;
  directory: string;
  name: string;
  prompt: string;
  trigger: { type: "cron"; cron: string; tz: string };
  paused: boolean;
  unmapped: string[];
}

export interface MigrationPlan {
  snapshot: string;
  source: string;
  root: string;
  agents: AgentPlan[];
  people: PeoplePlan;
  automations: AutomationPlan[];
  unmapped: string[];
}

export interface PlanOptions {
  snapshot: string;
  source: string;
  root: string;
  config: HostConfig;
}

/** Resolve a path to its canonical absolute form, following an existing ancestor's symlinks. */
export function canonicalPath(path: string): string {
  const absolute = resolve(path);
  const tail: string[] = [];
  let current = absolute;
  for (;;) {
    try {
      const real = realpathSync(current);
      return tail.length === 0 ? real : join(real, ...tail.toReversed());
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT") throw error;
      const parent = dirname(current);
      if (parent === current) return absolute;
      tail.push(basename(current));
      current = parent;
    }
  }
}

const CLAUDE_MODEL_ALIASES: Readonly<Record<string, string>> = {
  opus: "claude-opus-5-5",
  sonnet: "claude-sonnet-5-5",
};

/** The instance's only chat providers (the user, 2026-12-15): Claude through the cc-proxy pool, and Gemini AI (Google's Gemini API). */
export const CHAT_PROVIDERS: readonly string[] = ["claude-agent", "google"];

/** Old models whose provider the instance doesn't have, moved to a Claude model (the user, 2026-12-15). */
const REMAPPED_MODELS: Readonly<Record<string, string>> = {
  "azure:gpt-6.2-sol": "claude-sonnet-5-5",
};

/** Old model + engine + effort -> OpenCode model ref (providerID/modelID#variant), per AGENTS-MIGRATION.md. */
export function mapModel(engine: string, model: string, effort: string): string {
  if (engine === "claude") {
    const modelId = CLAUDE_MODEL_ALIASES[model] ?? model;
    if (!modelId.startsWith("claude-"))
      throw new Error(`unmapped Claude model ${JSON.stringify(model)} (engine claude)`);
    return `claude-agent/${modelId}#${effort}`;
  }
  if (engine === "aisdk") {
    const remapped = REMAPPED_MODELS[model];
    if (remapped) return `claude-agent/${remapped}#${effort}`;
    const colon = model.indexOf(":");
    if (colon <= 0 || colon === model.length - 1)
      throw new Error(`unmapped aisdk model ${JSON.stringify(model)}: expected provider:model`);
    const provider = model.slice(0, colon);
    if (provider !== "google")
      throw new Error(
        `unmapped aisdk model ${JSON.stringify(model)}: the instance has no ${provider} provider`,
      );
    // Gemini AI's thinking level stays OpenCode's default for the model.
    return `google/${model.slice(colon + 1)}`;
  }
  throw new Error(`unmapped engine ${JSON.stringify(engine)} for model ${JSON.stringify(model)}`);
}

/** The report's note for a model the migration moved to another provider, if any. */
export function remappedModelNote(
  engine: string,
  model: string,
  mapped: string,
): string | undefined {
  return engine === "aisdk" && REMAPPED_MODELS[model]
    ? `model ${model} has no provider on the new instance; it runs ${mapped}`
    : undefined;
}

export const GMAIL_TOOLS = [
  "gmail_search_threads",
  "gmail_read_thread",
  "gmail_list_drafts",
  "gmail_create_draft",
  "gmail_send_draft",
  "gmail_send_message",
  "gmail_list_labels",
  "gmail_create_label",
  "gmail_list_filters",
  "gmail_create_filter",
] as const;

export const CALENDAR_TOOLS = [
  "calendar_list_calendars",
  "calendar_list_events",
  "calendar_search_events",
  "calendar_create_event",
] as const;

/** Google tools that act for the person: always asked (the instance config asks for the same three). */
const GOOGLE_ACTING_TOOLS = new Set<string>([
  "gmail_send_draft",
  "gmail_send_message",
  "calendar_create_event",
]);
/** Files an agent may not change (PLAN §2 rule 1), refused for both of OpenCode's file-writing actions. */
const PROTECTED_FILES = ["AGENTS.md", "CLAUDE.md", ".claude/**", "opencode.json*"];

export function parseTools(json: string): AgentTools {
  const parsed: unknown = JSON.parse(json);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
    throw new Error("tools_json is not an object");
  return parsed as AgentTools;
}

export function parseAppearance(json: string | null): {
  color: string;
  icon: { kind: "lucide"; name: string };
} {
  if (!json) throw new Error("agent has no appearance_json");
  const parsed: unknown = JSON.parse(json);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
    throw new Error("appearance_json is not an object");
  const appearance = parsed as AgentAppearance;
  const name = appearance.icon?.name;
  const kind = appearance.icon?.kind;
  const color = appearance.color;
  if (!name || kind !== "lucide" || !color || !hasLucideIcon(name))
    throw new Error(`unsupported appearance ${json}`);
  return { color, icon: { kind, name } };
}

/**
 * OpenCode permission rules; the last matching rule wins. Old Trustme pre-allowed its built-in tools and asked only for
 * paths outside the folder and for acting tools, so the default is allow, with the old per-agent toggles after it.
 * Action names are OpenCode 2.5's own: `shell` (not bash), `edit` and `write`, `external_directory`, `webfetch`,
 * `websearch`; Trustme's plugin tools use their tool names.
 */
export function buildPermissions(input: {
  tools: AgentTools;
  browser: boolean;
  google: { gmail: boolean; calendar: boolean; person?: string };
  messageAgents: string[];
}): PermissionRule[] {
  const { tools, browser, google } = input;
  const rules: PermissionRule[] = [{ action: "*", resource: "*", effect: "allow" }];
  rules.push({ action: "external_directory", resource: "*", effect: "ask" });
  for (const resource of PROTECTED_FILES)
    for (const action of ["edit", "write"]) rules.push({ action, resource, effect: "deny" });
  rules.push({ action: "shell", resource: "*", effect: tools.bash === true ? "allow" : "deny" });
  const web: PermissionEffect = tools.web === true ? "allow" : "deny";
  rules.push({ action: "webfetch", resource: "*", effect: web });
  rules.push({ action: "websearch", resource: "*", effect: web });
  rules.push({ action: "browser_act", resource: "*", effect: browser ? "allow" : "deny" });
  for (const tool of GMAIL_TOOLS) {
    let effect: PermissionEffect = "deny";
    if (google.gmail) effect = GOOGLE_ACTING_TOOLS.has(tool) ? "ask" : "allow";
    rules.push({ action: tool, resource: "*", effect });
  }
  for (const tool of CALENDAR_TOOLS) {
    let effect: PermissionEffect = "deny";
    if (google.calendar) effect = GOOGLE_ACTING_TOOLS.has(tool) ? "ask" : "allow";
    rules.push({ action: tool, resource: "*", effect });
  }
  rules.push({
    action: "execute",
    resource: "*",
    effect: tools.codeMode === true ? "allow" : "deny",
  });
  rules.push({
    action: "generate_image",
    resource: "*",
    effect: tools.imageGeneration === true ? "allow" : "deny",
  });
  rules.push({
    action: "message_agent",
    resource: "*",
    effect: input.messageAgents.length > 0 ? "allow" : "deny",
  });
  return rules;
}

/** Transliterate a display name into a stable lower-case id (invented names in tests; the host's names on a real run). */
export function personIdFromName(name: string): string {
  const turkish: Record<string, string> = {
    ç: "c",
    Ç: "c",
    ğ: "g",
    Ğ: "g",
    ı: "i",
    İ: "i",
    ö: "o",
    Ö: "o",
    ş: "s",
    Ş: "s",
    ü: "u",
    Ü: "u",
  };
  const mapped = [...name].map((ch) => turkish[ch] ?? ch).join("");
  const ascii = mapped.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const slug = ascii
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32)
    .replace(/-+$/g, "");
  return slug || "person";
}

function uniqueId(base: string, used: Set<string>): string {
  if (!used.has(base)) {
    used.add(base);
    return base;
  }
  for (let index = 2; ; index++) {
    const candidate = `${base.slice(0, 28)}-${index}`;
    if (!used.has(candidate)) {
      used.add(candidate);
      return candidate;
    }
  }
}

/** Person id for each old user: name slug, or e2e for Access service-token principals. */
export function derivePersonIds(users: UserRow[]): Map<string, string> {
  const used = new Set<string>();
  const ids = new Map<string, string>();
  for (const user of users) {
    const id =
      user.common_name !== null
        ? uniqueId("e2e", used)
        : uniqueId(personIdFromName(user.name), used);
    ids.set(user.id, id);
  }
  return ids;
}

export function readOldConfig(sourceRoot: string): {
  accessTeam: string;
  accessAud: string;
  raw: Record<string, unknown>;
} {
  const file = join(sourceRoot, "config", "config.json");
  if (!existsSync(file)) throw new Error(`old config not found: ${file}`);
  const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
    throw new Error("old config config.json is not an object");
  const raw = parsed as Record<string, unknown>;
  const accessTeam = raw.accessTeam;
  const accessAud = raw.accessAud;
  if (typeof accessTeam !== "string" || !accessTeam)
    throw new Error("old config has no accessTeam");
  if (typeof accessAud !== "string" || !accessAud) throw new Error("old config has no accessAud");
  return { accessTeam, accessAud, raw };
}

function teamDomain(accessTeam: string): string {
  return accessTeam.endsWith(".cloudflareaccess.com")
    ? accessTeam
    : `${accessTeam}.cloudflareaccess.com`;
}

export function buildPeople(options: {
  sourceRoot: string;
  users: UserRow[];
  instructions: InstructionRow[];
}): PeoplePlan {
  const oldConfig = readOldConfig(options.sourceRoot);
  const notes: string[] = [];
  const idByUser = derivePersonIds(options.users);
  const people: PersonEntry[] = [];
  const avatars: PeoplePlan["avatars"] = [];
  for (const user of options.users) {
    const id = idByUser.get(user.id)!;
    const entry: PersonEntry = { id, name: user.name };
    if (user.email) entry.email = user.email;
    if (user.avatar) {
      const relativeAvatar = user.avatar.replace(/^avatars\//, "");
      if (!user.avatar.startsWith("avatars/") || relativeAvatar.includes("..") || !relativeAvatar)
        throw new Error(`unsupported avatar path ${JSON.stringify(user.avatar)}`);
      const ext = extname(relativeAvatar) || ".jpg";
      const targetRelative = `avatars/${id}${ext}`;
      entry.avatar = targetRelative;
      avatars.push({
        personId: id,
        source: join(options.sourceRoot, "avatars", relativeAvatar),
        target: targetRelative,
        relative: targetRelative,
      });
    }
    if (user.common_name) entry.serviceTokens = [user.common_name];
    people.push(entry);
  }
  const localUser =
    options.users.find((user) => user.role === "admin" && user.common_name === null) ??
    options.users.find((user) => user.email !== null) ??
    options.users[0];
  if (!localUser) throw new Error("snapshot has no users");
  const local = idByUser.get(localUser.id)!;
  const latest = new Map<string, InstructionRow>();
  for (const row of options.instructions) {
    const previous = latest.get(row.user_id);
    if (!previous || row.revision > previous.revision) latest.set(row.user_id, row);
  }
  const instructions: PeoplePlan["instructions"] = [];
  for (const row of latest.values()) {
    const personId = idByUser.get(row.user_id);
    if (!personId) {
      notes.push(`personal instruction for unknown user ${row.user_id} dropped`);
      continue;
    }
    instructions.push({ personId, revision: row.revision, body: row.body });
  }
  return {
    data: {
      access: { team: teamDomain(oldConfig.accessTeam), aud: [oldConfig.accessAud] },
      local,
      people,
    },
    avatars,
    instructions,
    notes,
  };
}

export function createScheduleAutomation(
  schedule: ScheduleRow,
  agentSlug: string,
  agentDir: string,
): AutomationPlan | { skipped: string } {
  let spec: unknown;
  try {
    spec = JSON.parse(schedule.spec_json);
  } catch {
    return { skipped: `schedule ${schedule.id} has invalid spec_json` };
  }
  if (typeof spec !== "object" || spec === null || Array.isArray(spec))
    return { skipped: `schedule ${schedule.id} has no trigger object` };
  const record = spec as { type?: unknown; cron?: unknown };
  if (record.type !== "cron" || typeof record.cron !== "string")
    return {
      skipped: `schedule ${schedule.id} trigger type ${JSON.stringify(record.type)} not mapped`,
    };
  const unmapped: string[] = [];
  for (const field of [
    "missed_policy",
    "limit_policy",
    "run_in",
    "created_by",
    "temporary",
    "expires_at",
    "acting_user_id",
  ] as const)
    if (schedule[field] !== null && schedule[field] !== 0 && schedule[field] !== undefined)
      unmapped.push(`${field}=${String(schedule[field])}`);
  return {
    agent: agentSlug,
    directory: agentDir,
    name: schedule.name,
    prompt: schedule.prompt,
    trigger: { type: "cron", cron: record.cron, tz: schedule.timezone },
    paused: schedule.active !== 1,
    unmapped,
  };
}

export function folderStats(dir: string): FolderStats {
  const stats: FolderStats = { files: 0, dirs: 0, bytes: 0, memoryFiles: 0, memoryEntries: 0 };
  const walk = (current: string, relative: string) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      const rel = relative ? `${relative}/${entry.name}` : entry.name;
      const info = lstatSync(path);
      if (info.isSymbolicLink()) throw new Error(`symlink not supported in agent folder: ${path}`);
      if (info.isDirectory()) {
        stats.dirs++;
        walk(path, rel);
        continue;
      }
      stats.files++;
      stats.bytes += info.size;
      if (rel.startsWith("memory/")) {
        stats.memoryFiles++;
        const text = readFileSync(path, "utf8");
        for (const line of text.split(/\r?\n/)) if (/^\s*-\s/.test(line)) stats.memoryEntries++;
      }
    }
  };
  walk(dir, "");
  return stats;
}

function readInstructions(sourceDir: string, unmapped: string[]): string {
  const agentsFile = join(sourceDir, "AGENTS.md");
  if (existsSync(agentsFile)) return readFileSync(agentsFile, "utf8");
  const claudeFile = join(sourceDir, "CLAUDE.md");
  if (existsSync(claudeFile)) {
    unmapped.push("AGENTS.md missing; CLAUDE.md used as instructions");
    return readFileSync(claudeFile, "utf8");
  }
  unmapped.push("no AGENTS.md or CLAUDE.md; instructions empty");
  return "";
}

function parseJsonArray(value: string, field: string): string[] {
  const parsed: unknown = JSON.parse(value);
  if (!Array.isArray(parsed) || parsed.some((item) => typeof item !== "string"))
    throw new Error(`${field} is not a string array`);
  return parsed as string[];
}

function unmappedAgentFields(row: AgentRow, tools: AgentTools, unmapped: string[]): void {
  if (row.compact_window !== 300000) unmapped.push(`compact_window=${row.compact_window}`);
  if (row.max_subagents !== 4) unmapped.push(`max_subagents=${row.max_subagents}`);
  if (row.permission_mode !== "default") unmapped.push(`permission_mode=${row.permission_mode}`);
  if (row.avatar) unmapped.push(`avatar=${row.avatar}`);
  if (row.archived_at !== null) unmapped.push(`archived_at=${row.archived_at}`);
  const known = new Set([
    "bash",
    "browser",
    "web",
    "google",
    "codeMode",
    "imageGeneration",
    "agents",
  ]);
  for (const key of Object.keys(tools)) if (!known.has(key)) unmapped.push(`tools.${key}`);
}

export function readSnapshot(
  snapshotPath: string,
  sourceRoot: string,
): {
  agents: AgentRow[];
  users: UserRow[];
  schedules: ScheduleRow[];
  instructions: InstructionRow[];
} {
  const snapshot = canonicalPath(snapshotPath);
  const live = canonicalPath(join(sourceRoot, "state.sqlite"));
  if (snapshot === live)
    throw new Error("refusing to read the live trustme database; pass a snapshot copy");
  if (!existsSync(snapshot)) throw new Error(`snapshot not found: ${snapshot}`);
  const db = new Database(snapshot, { readonly: true });
  try {
    const agents = db
      .query(
        "select id, slug, name, avatar, owner_ids, model, engine, tools_json, permission_mode, compact_window, max_subagents, appearance_json, effort, google_confirms_by, archived_at from agents order by created_at, slug",
      )
      .all() as AgentRow[];
    const users = db
      .query("select id, email, common_name, name, role, avatar from users order by rowid")
      .all() as UserRow[];
    const instructions = db
      .query("select user_id, revision, body from user_instructions order by user_id, revision")
      .all() as InstructionRow[];
    const schedules = db
      .query(
        "select id, agent_id, name, prompt, spec_json, timezone, active, missed_policy, limit_policy, run_in, created_by, temporary, expires_at, acting_user_id, source_thread_id, revision, agent_constrained, interval_anchor_at from schedules order by created_at, id",
      )
      .all() as ScheduleRow[];
    return { agents, users, schedules, instructions };
  } finally {
    db.close();
  }
}

function readOldFolder(sourceRoot: string, slug: string): string {
  const dir = join(sourceRoot, "agents", slug);
  if (!existsSync(dir) || !lstatSync(dir).isDirectory())
    throw new Error(`old agent folder missing: ${dir}`);
  return dir;
}

interface AgentPlanContext {
  sourceRoot: string;
  root: string;
  config: HostConfig;
  personIdByUser: Map<string, string>;
  agentsById: Map<string, AgentRow>;
  /** Owns an agent whose old owners map to nobody. */
  local: string;
}

/**
 * The agent's owner: the config's choice, else its creator (its first old owner), else the local person. A private
 * agent stays shared with its other old owners; any other starts shared with no one.
 */
function agentOwnership(row: AgentRow, context: AgentPlanContext, unmapped: string[]) {
  const oldOwners: string[] = [];
  for (const ownerId of parseJsonArray(row.owner_ids, "owner_ids")) {
    const personId = context.personIdByUser.get(ownerId);
    if (!personId) {
      unmapped.push(`owner ${ownerId} not found`);
      continue;
    }
    if (!oldOwners.includes(personId)) oldOwners.push(personId);
  }
  const isPrivate = context.config.private?.[row.slug] === true;
  const chosen = context.config.owners?.[row.slug];
  if (chosen && ![...context.personIdByUser.values()].includes(chosen))
    throw new Error(`host config owners.${row.slug}: ${chosen} is not one of the people`);
  const owner = chosen ?? oldOwners[0] ?? context.local;
  return { isPrivate, owner, sharedWith: isPrivate ? oldOwners.filter((id) => id !== owner) : [] };
}

function planAgent(row: AgentRow, context: AgentPlanContext): AgentPlan {
  const sourceDir = readOldFolder(context.sourceRoot, row.slug);
  const dir = join(context.root, "agents", row.slug);
  const tools = parseTools(row.tools_json);
  const appearance = parseAppearance(row.appearance_json);
  const browser = tools.browser?.enabled === true;
  const agentUnmapped: string[] = [];
  // The old "Google confirms by" person becomes the agent's Google person: whose account its automations use.
  const googlePerson = row.google_confirms_by
    ? context.personIdByUser.get(row.google_confirms_by)
    : undefined;
  if (row.google_confirms_by && !googlePerson)
    agentUnmapped.push(`google_confirms_by ${row.google_confirms_by} not found`);
  const google = {
    gmail: tools.google?.gmail === true,
    calendar: tools.google?.calendar === true,
    ...(googlePerson ? { person: googlePerson } : {}),
  };
  if (row.archived_at !== null) agentUnmapped.push(`archived_at=${row.archived_at} still migrated`);
  const { isPrivate, owner, sharedWith } = agentOwnership(row, context, agentUnmapped);
  const messageAgents: string[] = [];
  for (const targetId of tools.agents ?? []) {
    const target = context.agentsById.get(targetId);
    if (!target) {
      agentUnmapped.push(`message target ${targetId} not found`);
      continue;
    }
    messageAgents.push(join(context.root, "agents", target.slug));
  }
  unmappedAgentFields(row, tools, agentUnmapped);
  const model = mapModel(row.engine, row.model, row.effort);
  const remapped = remappedModelNote(row.engine, row.model, model);
  if (remapped) agentUnmapped.push(remapped);
  return {
    slug: row.slug,
    id: row.slug,
    name: row.name,
    sourceDir,
    dir,
    model,
    instructions: readInstructions(sourceDir, agentUnmapped),
    permissions: buildPermissions({ tools, browser, google, messageAgents }),
    browser,
    google,
    messageAgents,
    private: isPrivate,
    owner,
    sharedWith,
    icon: appearance.icon.name,
    color: appearance.color,
    oldModel: row.model,
    oldEngine: row.engine,
    effort: row.effort,
    stats: folderStats(sourceDir),
    unmapped: agentUnmapped,
  };
}

function planAutomations(
  schedules: ScheduleRow[],
  agents: AgentPlan[],
  agentsById: Map<string, AgentRow>,
  unmapped: string[],
): AutomationPlan[] {
  const agentsBySlug = new Map(agents.map((agent) => [agent.slug, agent]));
  const automations: AutomationPlan[] = [];
  for (const schedule of schedules) {
    const oldAgent = agentsById.get(schedule.agent_id);
    if (!oldAgent) {
      unmapped.push(`schedule ${schedule.name}: agent ${schedule.agent_id} not found`);
      continue;
    }
    const plannedAgent = agentsBySlug.get(oldAgent.slug);
    if (!plannedAgent) continue;
    const automation = createScheduleAutomation(schedule, oldAgent.slug, plannedAgent.dir);
    if ("skipped" in automation) {
      unmapped.push(`schedule ${schedule.name}: ${automation.skipped}`);
      continue;
    }
    automations.push(automation);
    for (const note of automation.unmapped) unmapped.push(`schedule ${schedule.name}: ${note}`);
  }
  return automations;
}

export function buildPlan(options: PlanOptions): MigrationPlan {
  const sourceRoot = canonicalPath(options.source);
  const root = canonicalPath(options.root);
  if (root === sourceRoot) throw new Error("--root must differ from --source");
  const snapshot = canonicalPath(options.snapshot);
  if (snapshot === canonicalPath(join(sourceRoot, "state.sqlite")))
    throw new Error("refusing to read the live trustme database; pass a snapshot copy");
  const snapshotData = readSnapshot(options.snapshot, options.source);
  const unmapped: string[] = [];
  const people = buildPeople({
    sourceRoot,
    users: snapshotData.users,
    instructions: snapshotData.instructions,
  });
  unmapped.push(...people.notes);
  const agentsById = new Map(snapshotData.agents.map((agent) => [agent.id, agent]));
  const context: AgentPlanContext = {
    sourceRoot,
    root,
    config: options.config,
    personIdByUser: derivePersonIds(snapshotData.users),
    agentsById,
    local: people.data.local,
  };
  const agents = snapshotData.agents.map((row) => planAgent(row, context));
  for (const agent of agents)
    for (const note of agent.unmapped) unmapped.push(`agent ${agent.slug}: ${note}`);
  const automations = planAutomations(snapshotData.schedules, agents, agentsById, unmapped);
  return { snapshot, source: sourceRoot, root, agents, people, automations, unmapped };
}

export function trustmeAgentsDocument(plan: MigrationPlan): string {
  const agents: Record<string, unknown> = {};
  for (const agent of [...plan.agents].sort((a, b) => a.slug.localeCompare(b.slug))) {
    agents[agent.dir] = {
      id: agent.id,
      name: agent.name,
      model: agent.model,
      instructions: agent.instructions,
      permissions: agent.permissions,
      browser: agent.browser,
      google: agent.google,
      messageAgents: agent.messageAgents,
    };
  }
  return `${JSON.stringify({ agents }, null, 2)}\n`;
}

export function daemonAgentsDocument(plan: MigrationPlan): string {
  const agents: Record<string, { owner: string; sharedWith: string[] }> = {};
  for (const agent of [...plan.agents].sort((a, b) => a.slug.localeCompare(b.slug))) {
    agents[agent.dir] = { owner: agent.owner, sharedWith: agent.sharedWith };
  }
  return `${JSON.stringify({ agents }, null, 2)}\n`;
}

export function peopleDocument(plan: MigrationPlan): string {
  return `${JSON.stringify(plan.people.data, null, 2)}\n`;
}

export function peopleInstructionsDocument(plan: MigrationPlan): string | null {
  if (plan.people.instructions.length === 0) return null;
  const instructions: Record<string, { revision: number; body: string }> = {};
  for (const item of [...plan.people.instructions].sort((a, b) =>
    a.personId.localeCompare(b.personId),
  ))
    instructions[item.personId] = { revision: item.revision, body: item.body };
  return `${JSON.stringify({ instructions }, null, 2)}\n`;
}

export function manifestDocument(plan: MigrationPlan): string {
  const agents = [...plan.agents]
    .sort((a, b) => a.slug.localeCompare(b.slug))
    .map((agent) => ({
      slug: agent.slug,
      id: agent.id,
      name: agent.name,
      directory: agent.dir,
      icon: agent.icon,
      color: agent.color,
      png: `icons/${agent.slug}.png`,
    }));
  return `${JSON.stringify({ version: 1, agents, automations: plan.automations }, null, 2)}\n`;
}
