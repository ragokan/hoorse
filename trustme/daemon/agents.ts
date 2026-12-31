// Agents, ownership and visibility (INTERFACES.md §3). An agent is a folder under <root>/agents with one main session;
// its name and picture are its OpenCode project's. Its owner, who it is shared with and its main session live in
// <root>/daemon/agents.json, which only this daemon writes after migration.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { type Activity, type ActivityAgent, type AgentActivity, NO_ACTIVITY } from "./activity";
import { changeAgents, readAgents, record } from "./agent-settings-files";
import type { People, Person } from "./people";

export interface AgentRule {
  /** The one person the agent belongs to. */
  owner: string;
  /** The people besides its owner who see and use it. */
  sharedWith: string[];
  mainSessionId?: string;
  /** Archived by its owner: nobody sees it until they restore it (Settings → Archived). */
  archived?: true;
}

export interface AgentView {
  directory: string;
  name: string;
  /** `picture` names the `override` picture, for an app that asks (see `list`). */
  icon?: { override?: string; color?: string; picture?: string };
  owner: string;
  sharedWith: string[];
  mainSessionId?: string;
  /** The main conversation's last message, running turn, waiting requests and the caller's unread replies. */
  activity: AgentActivity;
  /** Always true: apps built before owners read it as "not everyone's". */
  private: true;
}

export interface PersonView {
  id: string;
  name: string;
  avatar?: string;
  /** Always false: nobody sees every agent. Apps built before owners require the field. */
  seesAll: false;
}

/**
 * The one visibility rule: an agent is seen by its owner and the people it is shared with. Nobody sees them all, and
 * nobody sees an archived agent.
 */
export function canSee(person: Pick<Person, "id">, rule: AgentRule): boolean {
  return !rule.archived && (rule.owner === person.id || rule.sharedWith.includes(person.id));
}

function ids(value: unknown, owner: string): string[] {
  if (!Array.isArray(value)) return [];
  const kept = value.filter((id): id is string => typeof id === "string" && id !== owner);
  return [...new Set(kept)];
}

/** What the agents need from OpenCode: its projects and sessions, called as the daemon itself. */
export interface AgentsBackend {
  projects(): Promise<
    { worktree: string; name?: string; icon?: { override?: string; color?: string } }[]
  >;
  /** The session's folder, or null when OpenCode has no such session. */
  sessionFolder(sessionID: string): Promise<string | null>;
  createSession(directory: string, title: string): Promise<string>;
  /** Tells every app to refetch the agents list. */
  changed(): void;
}

export class AgentError extends Error {}

/** One agents.json row; a row without an owner is `local`'s. */
function ruleOf(row: Record<string, unknown>, local: string): AgentRule {
  const owner = typeof row.owner === "string" && row.owner ? row.owner : local;
  return {
    owner,
    sharedWith: ids(row.sharedWith, owner),
    ...(typeof row.mainSessionId === "string" ? { mainSessionId: row.mainSessionId } : {}),
    ...(row.archived === true ? { archived: true as const } : {}),
  };
}

export const AVATAR_MAX_BYTES = 96 * 1024;
const AVATAR_TYPES: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
};

export class Agents {
  readonly agentsDir: string;
  readonly file: string;
  readonly entriesFile: string;
  private cached:
    | {
        key: string;
        rules: Map<string, AgentRule>;
        mainSessions: ReadonlySet<string>;
      }
    | undefined;
  private hiddenCache = new Map<string, ReadonlySet<string>>();
  private visibleCache = new Map<string, ReadonlySet<string>>();
  private opening = new Map<string, Promise<string>>();
  private avatars = new Map<string, { key: string; uri: string | undefined }>();

  constructor(
    readonly root: string,
    readonly people: People,
    private readonly backend: AgentsBackend,
    private readonly activity?: Activity,
  ) {
    this.agentsDir = join(root, "agents");
    this.file = join(root, "daemon", "agents.json");
    this.entriesFile = join(root, "opencode", "config", "opencode", "trustme-agents.json");
  }

  private state() {
    let key = "absent";
    try {
      const info = statSync(this.file);
      key = `${info.mtimeMs}:${info.size}`;
    } catch {
      // No agents.json yet: every agent folder is shared, and the key says the file is absent.
    }
    try {
      key += `|${statSync(this.agentsDir).mtimeMs}`;
    } catch {
      // No agents folder yet: there are no agents to list.
    }
    key += `|${this.people.revision()}`;
    if (this.cached?.key === key) return this.cached;
    // A folder agents.json gives no owner (a new folder, or a file from before owners) is the local person's, and
    // nobody else's until they share it.
    const local = this.people.current().local;
    const rules = new Map<string, AgentRule>();
    for (const [directory, value] of Object.entries(readAgents(this.file)))
      rules.set(directory, ruleOf(record(value) ?? {}, local));
    if (existsSync(this.agentsDir))
      for (const name of readdirSync(this.agentsDir)) {
        if (name.startsWith(".")) continue;
        const directory = join(this.agentsDir, name);
        if (!rules.has(directory) && statSync(directory).isDirectory())
          rules.set(directory, { owner: local, sharedWith: [] });
      }
    const mainSessions = new Set<string>();
    for (const rule of rules.values()) if (rule.mainSessionId) mainSessions.add(rule.mainSessionId);
    this.cached = { key, rules, mainSessions };
    this.hiddenCache.clear();
    this.visibleCache.clear();
    return this.cached;
  }

  rule(directory: string): AgentRule | undefined {
    return this.state().rules.get(directory);
  }

  /** Every agent's main session id. */
  mainSessions(): ReadonlySet<string> {
    return this.state().mainSessions;
  }

  /**
   * Who hears about a session in this folder (INTERFACES.md §4): its turn's author when they still see the agent;
   * otherwise everyone who sees it (its owner and the people it is shared with). A folder that is no agent's, or a
   * session OpenCode can't place, is nobody's: no member sees it.
   */
  audience(directory: string | null, author: string | undefined): Set<string> {
    const people = this.people.current().people;
    const agent = directory
      ? [...this.state().rules].find(
          ([folder]) => directory === folder || directory.startsWith(folder + "/"),
        )
      : undefined;
    if (!agent) return new Set();
    const rule = agent[1];
    const seeing = people.filter((person) => canSee(person, rule)).map((person) => person.id);
    if (author && seeing.includes(author)) return new Set([author]);
    return new Set(seeing);
  }

  /** The agent folders a person may not see. */
  hiddenFor(person: Person | undefined): ReadonlySet<string> {
    return this.folders(this.hiddenCache, person, false);
  }

  /** The agent folders a person may see: the only folders their connection reaches. */
  visibleFor(person: Person | undefined): ReadonlySet<string> {
    return this.folders(this.visibleCache, person, true);
  }

  private folders(
    cache: Map<string, ReadonlySet<string>>,
    person: Person | undefined,
    seen: boolean,
  ): ReadonlySet<string> {
    const { rules } = this.state();
    const key = person?.id ?? "";
    const known = cache.get(key);
    if (known) return known;
    const folders = new Set<string>();
    for (const [directory, rule] of rules)
      if ((person !== undefined && canSee(person, rule)) === seen) folders.add(directory);
    cache.set(key, folders);
    return folders;
  }

  private entryNames(): Map<string, string> {
    const names = new Map<string, string>();
    try {
      for (const [directory, value] of Object.entries(readAgents(this.entriesFile))) {
        const name = record(value)?.name;
        if (typeof name === "string" && name) names.set(directory, name);
      }
    } catch {
      // No readable entries file: names come from the projects or the folders.
    }
    return names;
  }

  private async views(person: Person, directories: string[]): Promise<AgentView[]> {
    const conversations: ActivityAgent[] = [];
    for (const directory of directories) {
      const mainSessionId = this.rule(directory)?.mainSessionId;
      conversations.push(mainSessionId ? { directory, mainSessionId } : { directory });
    }
    const [projects, activity] = await Promise.all([
      this.backend.projects().catch(() => []),
      this.activity?.of(person.id, conversations),
    ]);
    const byFolder = new Map(projects.map((project) => [project.worktree, project]));
    const names = this.entryNames();
    return directories.map((directory) => {
      const rule = this.rule(directory)!;
      const project = byFolder.get(directory);
      const icon =
        project?.icon && (project.icon.override || project.icon.color)
          ? {
              ...(project.icon.override ? { override: project.icon.override } : {}),
              ...(project.icon.color ? { color: project.icon.color } : {}),
            }
          : undefined;
      return {
        directory,
        name: project?.name || names.get(directory) || basename(directory),
        ...(icon ? { icon } : {}),
        owner: rule.owner,
        sharedWith: [...rule.sharedWith],
        ...(rule.mainSessionId ? { mainSessionId: rule.mainSessionId } : {}),
        activity: activity?.get(directory) ?? NO_ACTIVITY,
        private: true as const,
      };
    });
  }

  /**
   * Apps read this again on every change, and the pictures are nearly all of it. An app that sends `pictures`, the names
   * of those it has, gets each picture's name and only the pictures it lacks; one that doesn't (0.1.10) gets them all.
   */
  async list(person: Person, input?: unknown): Promise<AgentView[]> {
    const { rules } = this.state();
    const visible = [...rules]
      .filter(([, rule]) => canSee(person, rule))
      .map(([directory]) => directory);
    const views = await this.views(person, visible);
    const known = record(input)?.pictures;
    if (Array.isArray(known))
      for (const view of views) {
        if (!view.icon?.override) continue;
        const { override, ...icon } = view.icon;
        const picture = createHash("sha256").update(override).digest("base64url");
        view.icon = { ...icon, picture, ...(known.includes(picture) ? {} : { override }) };
      }
    return views.sort((a, b) => a.name.localeCompare(b.name));
  }

  private visibleRule(person: Person, directory: unknown): { directory: string; rule: AgentRule } {
    if (typeof directory !== "string") throw new AgentError("directory is required");
    const rule = this.rule(directory);
    if (!rule || !canSee(person, rule)) throw new AgentError("No such agent");
    return { directory, rule };
  }

  private write(directory: string, next: AgentRule) {
    changeAgents(this.file, (agents) => {
      const row: Record<string, unknown> = { ...record(agents[directory]), ...next };
      // Before owners, a row said whether everyone saw the agent; nothing reads that now.
      delete row.private;
      if (!next.mainSessionId) delete row.mainSessionId;
      agents[directory] = row;
    });
    this.cached = undefined;
  }

  /** Who else sees the agent: its owner's call alone. The owner is never in the list. */
  async share(person: Person, input: unknown): Promise<AgentView> {
    const value = record(input) ?? {};
    const { directory, rule } = this.visibleRule(person, value.directory);
    if (rule.owner !== person.id) throw new AgentError("Only the owner can share this agent");
    if (!Array.isArray(value.sharedWith)) throw new AgentError("sharedWith must be a list");
    const known = new Set(this.people.current().people.map((candidate) => candidate.id));
    if (value.sharedWith.some((id) => typeof id !== "string" || !known.has(id)))
      throw new AgentError("sharedWith names someone who isn't in the household");
    this.write(directory, { ...rule, sharedWith: ids(value.sharedWith, rule.owner) });
    this.backend.changed();
    return (await this.views(person, [directory]))[0];
  }

  /** The person has read the agent's main conversation: its unread count drops to nothing, on every device. */
  read(person: Person, input: unknown): void {
    const { rule } = this.visibleRule(person, record(input)?.directory);
    if (rule.mainSessionId) this.activity?.read(person.id, rule.mainSessionId);
  }

  /** The agent's main conversation, created on its first open (one creation at a time per agent). */
  async main(person: Person, input: unknown): Promise<string> {
    const { directory } = this.visibleRule(person, record(input)?.directory);
    const pending = this.opening.get(directory);
    if (pending) return pending;
    const opening = this.openMain(directory).finally(() => this.opening.delete(directory));
    this.opening.set(directory, opening);
    return opening;
  }

  private async openMain(directory: string): Promise<string> {
    const rule = this.rule(directory)!;
    if (rule.mainSessionId) {
      const folder = await this.backend.sessionFolder(rule.mainSessionId);
      if (folder === directory) return rule.mainSessionId;
    }
    const projects = await this.backend.projects().catch(() => []);
    const project = projects.find((candidate) => candidate.worktree === directory);
    const sessionId = await this.backend.createSession(
      directory,
      project?.name || this.entryNames().get(directory) || basename(directory),
    );
    this.write(directory, { ...this.rule(directory)!, mainSessionId: sessionId });
    this.backend.changed();
    return sessionId;
  }

  personView(person: Person): PersonView {
    return {
      id: person.id,
      name: person.name,
      seesAll: false,
      ...(person.avatar ? withAvatar(this.avatarUri(person)) : {}),
    };
  }

  /** The avatar file, as a data URI when it fits; undefined otherwise. */
  avatarUri(person: Person): string | undefined {
    const path = this.avatarPath(person);
    if (!path) return undefined;
    let key: string;
    try {
      const info = statSync(path);
      key = `${info.mtimeMs}:${info.size}`;
      if (info.size > AVATAR_MAX_BYTES) return undefined;
    } catch {
      return undefined;
    }
    const cached = this.avatars.get(person.id);
    if (cached?.key === key) return cached.uri;
    const type = AVATAR_TYPES[extname(path).toLowerCase()];
    const uri = type ? `data:${type};base64,${readFileSync(path).toString("base64")}` : undefined;
    this.avatars.set(person.id, { key, uri });
    return uri;
  }

  avatarPath(person: Person): string | undefined {
    return person.avatar ? join(this.root, "daemon", person.avatar) : undefined;
  }
}

function withAvatar(uri: string | undefined) {
  return uri ? { avatar: uri } : {};
}
