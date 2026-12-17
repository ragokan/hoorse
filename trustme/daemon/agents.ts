// Agents, sharing and visibility (INTERFACES.md §3). An agent is a folder under <root>/agents with one main session;
// its name and picture are its OpenCode project's. Sharing and the main session live in <root>/daemon/agents.json,
// which only this daemon writes after migration.
import {
  existsSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, extname, join } from "node:path";
import type { People, Person } from "./people";

export interface AgentRule {
  private: boolean;
  sharedWith: string[];
  mainSessionId?: string;
}

export interface AgentView {
  directory: string;
  name: string;
  icon?: { override?: string; color?: string };
  private: boolean;
  sharedWith: string[];
  mainSessionId?: string;
}

export interface PersonView {
  id: string;
  name: string;
  avatar?: string;
  seesAll: boolean;
}

/** The one visibility rule: everyone sees shared agents; a private one, its list and whoever sees everything. */
export function canSee(person: Person, rule: AgentRule): boolean {
  return person.seesAll || !rule.private || rule.sharedWith.includes(person.id);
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

const AVATAR_MAX_BYTES = 96 * 1024;
const AVATAR_TYPES: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
};

/** The object itself, or undefined for anything else (arrays included). */
export function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export class Agents {
  readonly agentsDir: string;
  readonly file: string;
  readonly entriesFile: string;
  private cached:
    | { key: string; rules: Map<string, AgentRule>; raw: Record<string, unknown> }
    | undefined;
  private hiddenCache = new Map<string, ReadonlySet<string>>();
  private opening = new Map<string, Promise<string>>();
  private avatars = new Map<string, { key: string; uri: string | undefined }>();

  constructor(
    readonly root: string,
    readonly people: People,
    private readonly backend: AgentsBackend,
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
    if (this.cached?.key === key) return this.cached;
    const raw = existsSync(this.file)
      ? (record(JSON.parse(readFileSync(this.file, "utf8"))) ?? {})
      : {};
    const rules = new Map<string, AgentRule>();
    const entries = record(raw.agents) ?? {};
    for (const [directory, value] of Object.entries(entries)) {
      const row = record(value) ?? {};
      rules.set(directory, {
        private: row.private === true,
        sharedWith: Array.isArray(row.sharedWith)
          ? row.sharedWith.filter((id): id is string => typeof id === "string")
          : [],
        ...(typeof row.mainSessionId === "string" ? { mainSessionId: row.mainSessionId } : {}),
      });
    }
    if (existsSync(this.agentsDir))
      for (const name of readdirSync(this.agentsDir)) {
        if (name.startsWith(".")) continue;
        const directory = join(this.agentsDir, name);
        if (!rules.has(directory) && statSync(directory).isDirectory())
          rules.set(directory, { private: false, sharedWith: [] });
      }
    this.cached = { key, rules, raw };
    this.hiddenCache.clear();
    return this.cached;
  }

  rule(directory: string): AgentRule | undefined {
    return this.state().rules.get(directory);
  }

  /**
   * Who hears about a session in this folder (INTERFACES.md §4): its turn's author when they still see the agent;
   * otherwise the agent's sharing list, or everyone who sees it when the list is empty. A folder that is no agent's
   * is everyone's.
   */
  audience(directory: string | null, author: string | undefined): Set<string> {
    const people = this.people.current().people;
    const owner = directory
      ? [...this.state().rules].find(
          ([folder]) => directory === folder || directory.startsWith(folder + "/"),
        )
      : undefined;
    if (!owner) return new Set(people.map((person) => person.id));
    const rule = owner[1];
    const seeing = people.filter((person) => canSee(person, rule)).map((person) => person.id);
    if (author && seeing.includes(author)) return new Set([author]);
    const listed = rule.sharedWith.filter((id) => seeing.includes(id));
    return new Set(listed.length > 0 ? listed : seeing);
  }

  /** The agent folders a person may not see. */
  hiddenFor(person: Person | undefined): ReadonlySet<string> {
    const { rules } = this.state();
    const key = `${this.people.revision()}|${person?.id ?? ""}`;
    const known = this.hiddenCache.get(key);
    if (known) return known;
    const hidden = new Set<string>();
    for (const [directory, rule] of rules)
      if (!person || !canSee(person, rule)) hidden.add(directory);
    this.hiddenCache.set(key, hidden);
    return hidden;
  }

  private entryNames(): Map<string, string> {
    const names = new Map<string, string>();
    try {
      const entries =
        record(record(JSON.parse(readFileSync(this.entriesFile, "utf8")))?.agents) ?? {};
      for (const [directory, value] of Object.entries(entries)) {
        const name = record(value)?.name;
        if (typeof name === "string" && name) names.set(directory, name);
      }
    } catch {
      // No readable entries file: names come from the projects or the folders.
    }
    return names;
  }

  private async views(directories: string[]): Promise<AgentView[]> {
    const projects = await this.backend.projects().catch(() => []);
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
        private: rule.private,
        sharedWith: [...rule.sharedWith],
        ...(rule.mainSessionId ? { mainSessionId: rule.mainSessionId } : {}),
      };
    });
  }

  async list(person: Person): Promise<AgentView[]> {
    const { rules } = this.state();
    const visible = [...rules]
      .filter(([, rule]) => canSee(person, rule))
      .map(([directory]) => directory);
    const views = await this.views(visible);
    return views.sort((a, b) => a.name.localeCompare(b.name));
  }

  private visibleRule(person: Person, directory: unknown): { directory: string; rule: AgentRule } {
    if (typeof directory !== "string") throw new AgentError("directory is required");
    const rule = this.rule(directory);
    if (!rule || !canSee(person, rule)) throw new AgentError("No such agent");
    return { directory, rule };
  }

  private write(directory: string, next: AgentRule) {
    const { raw } = this.state();
    const agents: Record<string, unknown> = { ...record(raw.agents) };
    agents[directory] = { ...record(agents[directory]), ...next };
    if (!next.mainSessionId) delete (agents[directory] as Record<string, unknown>).mainSessionId;
    const temporary = `${this.file}.${process.pid}.tmp`;
    writeFileSync(temporary, JSON.stringify({ ...raw, agents }, null, 2) + "\n", { mode: 0o600 });
    renameSync(temporary, this.file);
    this.cached = undefined;
  }

  async share(person: Person, input: unknown): Promise<AgentView> {
    const value = record(input) ?? {};
    const { directory, rule } = this.visibleRule(person, value.directory);
    if (typeof value.private !== "boolean") throw new AgentError("private must be true or false");
    if (!Array.isArray(value.sharedWith)) throw new AgentError("sharedWith must be a list");
    const known = new Set(this.people.current().people.map((candidate) => candidate.id));
    const sharedWith = [...new Set(value.sharedWith)];
    if (sharedWith.some((id) => typeof id !== "string" || !known.has(id)))
      throw new AgentError("sharedWith names someone who isn't in the household");
    this.write(directory, { ...rule, private: value.private, sharedWith: sharedWith as string[] });
    this.backend.changed();
    return (await this.views([directory]))[0]!;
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
    const [view] = await this.views([directory]);
    const sessionId = await this.backend.createSession(directory, view!.name);
    this.write(directory, { ...this.rule(directory)!, mainSessionId: sessionId });
    this.backend.changed();
    return sessionId;
  }

  personView(person: Person): PersonView {
    return {
      id: person.id,
      name: person.name,
      seesAll: person.seesAll,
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
