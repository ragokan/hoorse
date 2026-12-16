// Agent settings and creation (the `trustme.agent.{create,settings,update,archive,archived}` RPCs). An agent has one
// owner and a list of people the owner shared it with (daemon/agents.json); its model, instructions and tools live in
// the instance's trustme-agents.json, which the Trustme OpenCode plugin re-reads on change. Everything is checked
// here: the app only offers it.
//   - the owner and the people it is shared with may read its settings (the sheet is read only for the latter);
//   - only the owner may edit settings, instructions, tools and sharing, or archive and restore it;
//   - a person without access gets "No such agent" (never a hint it exists).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { renderLucideIconPng } from "../migrate/icons";
import { type ProjectBackend, type ProjectIcon } from "./agent-project";
import {
  claimFolder,
  readJson,
  record,
  type Json,
  writeAtomic,
  writeJson,
} from "./agent-settings-files";
import {
  type Appearance,
  DEFAULT_MODEL,
  parseAppearance,
  parseImage,
  parseInstructions,
  parseModel,
  parseName,
  parseReach,
} from "./agent-settings-input";
import { defaultPermissions, type Reach, type Rule, withReach } from "./agent-tools";
import { AgentError } from "./agents";
import type { People, Person } from "./people";

export interface AgentSettingsOptions {
  root: string;
  people: People;
  projects: ProjectBackend;
  /** Tells every app to refetch the agents list. */
  changed(): void;
  /** A 256×256 PNG of a glyph on a colour (default: the migration's renderer). */
  renderIcon?: (glyph: string, color: string) => Buffer;
  log?: (message: string) => void;
}

export interface AgentSettingsView {
  directory: string;
  name: string;
  owner: string;
  sharedWith: string[];
  archived: boolean;
  appearance?: Appearance;
  /** "provider/model" or "provider/model#variant". */
  model: string;
  instructions: string;
  /** Where the instructions are kept: the agent's entry, or the AGENTS.md in its folder. */
  instructionsSource: "entry" | "file";
  browser: boolean;
  google: { gmail: boolean; calendar: boolean; person?: string };
  messageAgents: string[];
  /** Only the owner edits; people it is shared with read. */
  canEdit: boolean;
  canShare: boolean;
  canArchive: boolean;
}

export interface ArchivedAgent {
  directory: string;
  name: string;
  appearance?: Appearance;
  /** 0 when it was archived before the time was kept. */
  archivedAt: number;
}

interface Row {
  owner?: string;
  sharedWith: string[];
  archived: boolean;
  /** When it was archived (ms); rows archived before this was kept have none. */
  archivedAt?: number;
  mainSessionId?: string;
}

interface Entry {
  id: string;
  name: string;
  model: string;
  instructions: string;
  permissions: Rule[];
  browser: boolean;
  google: { gmail: boolean; calendar: boolean; person?: string };
  messageAgents: string[];
  appearance?: Appearance;
  raw: Json;
}

const asStrings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

export class AgentSettings {
  private readonly rulesFile: string;
  private readonly entriesFile: string;
  private readonly agentsDir: string;
  private readonly render: (glyph: string, color: string) => Buffer;

  constructor(private readonly options: AgentSettingsOptions) {
    this.agentsDir = join(options.root, "agents");
    this.rulesFile = join(options.root, "daemon", "agents.json");
    this.entriesFile = join(options.root, "opencode", "config", "opencode", "trustme-agents.json");
    this.render = options.renderIcon ?? ((glyph, color) => renderLucideIconPng(glyph, color));
  }

  // ---- rules (daemon/agents.json) -------------------------------------------------------------

  private rows(): Map<string, Row> {
    const rows = new Map<string, Row>();
    for (const [directory, value] of Object.entries(
      record(readJson(this.rulesFile).agents) ?? {},
    )) {
      const row = record(value) ?? {};
      rows.set(directory, {
        ...(typeof row.owner === "string" ? { owner: row.owner } : {}),
        sharedWith: asStrings(row.sharedWith),
        archived: row.archived === true,
        ...(typeof row.archivedAt === "number" ? { archivedAt: row.archivedAt } : {}),
        ...(typeof row.mainSessionId === "string" ? { mainSessionId: row.mainSessionId } : {}),
      });
    }
    return rows;
  }

  /** Writes one row's fields into agents.json, keeping every other key (private, mainSessionId, other agents). */
  private writeRow(directory: string, fields: Json) {
    const raw = readJson(this.rulesFile);
    const agents = { ...record(raw.agents) };
    const next = { ...record(agents[directory]), ...fields };
    for (const key of Object.keys(next)) if (next[key] === undefined) delete next[key];
    agents[directory] = next;
    writeJson(this.rulesFile, { ...raw, agents });
  }

  private canEdit(person: Person, row: Row | undefined): row is Row {
    return !!row && (row.owner === person.id || row.sharedWith.includes(person.id));
  }

  private editable(person: Person, directory: unknown): { directory: string; row: Row } {
    if (typeof directory !== "string") throw new AgentError("directory is required");
    const row = this.rows().get(directory);
    if (!this.canEdit(person, row)) throw new AgentError("No such agent");
    if (row.archived && row.owner !== person.id) throw new AgentError("No such agent");
    return { directory, row };
  }

  // ---- entries (trustme-agents.json) ----------------------------------------------------------

  private entryDoc(): Json {
    return readJson(this.entriesFile);
  }

  private entryOf(directory: string, doc: Json = this.entryDoc()): Entry {
    const raw = record(record(doc.agents)?.[directory]) ?? {};
    const google = record(raw.google) ?? {};
    const appearance = record(raw.appearance);
    const id = directory.replace(/\/+$/, "").split("/").pop() ?? "";
    let shown: Appearance | undefined;
    if (appearance) {
      try {
        shown = parseAppearance(appearance.glyph, appearance.color);
      } catch {
        // An unreadable appearance is simply not shown; the next edit replaces it.
      }
    }
    return {
      id: typeof raw.id === "string" ? raw.id : id,
      name: typeof raw.name === "string" && raw.name ? raw.name : id,
      model: typeof raw.model === "string" && raw.model ? raw.model : DEFAULT_MODEL,
      instructions: typeof raw.instructions === "string" ? raw.instructions : "",
      permissions: Array.isArray(raw.permissions)
        ? (raw.permissions as Rule[])
        : defaultPermissions({
            browser: false,
            google: { gmail: false, calendar: false },
            messageAgents: [],
          }),
      browser: raw.browser === true,
      google: {
        gmail: google.gmail === true,
        calendar: google.calendar === true,
        ...(typeof google.person === "string" ? { person: google.person } : {}),
      },
      messageAgents: asStrings(raw.messageAgents),
      ...(shown ? { appearance: shown } : {}),
      raw,
    };
  }

  private writeEntry(directory: string, entry: Entry) {
    const doc = this.entryDoc();
    const agents = { ...record(doc.agents) };
    agents[directory] = {
      ...entry.raw,
      id: entry.id,
      name: entry.name,
      model: entry.model,
      instructions: entry.instructions,
      permissions: entry.permissions,
      browser: entry.browser,
      google: entry.google,
      messageAgents: entry.messageAgents,
      ...(entry.appearance ? { appearance: entry.appearance } : {}),
    };
    writeJson(this.entriesFile, { ...doc, agents });
  }

  private fileInstructions(directory: string): string {
    const file = join(directory, "AGENTS.md");
    return existsSync(file) ? readFileSync(file, "utf8") : "";
  }
  // ---- views ----------------------------------------------------------------------------------

  private knownPeople(): Set<string> {
    return new Set(this.options.people.current().people.map((person) => person.id));
  }

  private view(person: Person, directory: string, row: Row): AgentSettingsView {
    const entry = this.entryOf(directory);
    const source = entry.instructions ? "entry" : "file";
    return {
      directory,
      name: entry.name,
      owner: row.owner ?? "",
      sharedWith: [...row.sharedWith],
      archived: row.archived,
      ...(entry.appearance ? { appearance: entry.appearance } : {}),
      model: entry.model,
      instructions: source === "entry" ? entry.instructions : this.fileInstructions(directory),
      instructionsSource: source,
      browser: entry.browser,
      google: entry.google,
      messageAgents: entry.messageAgents,
      canEdit: row.owner === person.id,
      canShare: row.owner === person.id,
      canArchive: row.owner === person.id,
    };
  }

  settings(person: Person, input: unknown): { settings: AgentSettingsView } {
    const { directory, row } = this.editable(person, record(input)?.directory);
    return { settings: this.view(person, directory, row) };
  }

  /** The caller's own archived agents, for Settings → Archived agents. */
  archived(person: Person): { agents: ArchivedAgent[] } {
    const agents = [...this.rows()]
      .filter(([, row]) => row.archived && row.owner === person.id)
      .map(([directory, row]) => this.archivedView(directory, row))
      .sort((a, b) => a.name.localeCompare(b.name));
    return { agents };
  }

  private archivedView(directory: string, row: Row): ArchivedAgent {
    const entry = this.entryOf(directory);
    return {
      directory,
      name: entry.name,
      ...(entry.appearance ? { appearance: entry.appearance } : {}),
      archivedAt: row.archivedAt ?? 0,
    };
  }

  /** The agents among `directories` with Gmail or Calendar on (Settings → Providers & Google). */
  googleUses(
    directories: readonly string[],
  ): { directory: string; name: string; gmail: boolean; calendar: boolean }[] {
    const doc = this.entryDoc();
    return directories.flatMap((directory) => {
      const entry = this.entryOf(directory, doc);
      const { gmail, calendar } = entry.google;
      return gmail || calendar ? [{ directory, name: entry.name, gmail, calendar }] : [];
    });
  }

  // ---- picture --------------------------------------------------------------------------------

  private picture(
    value: Json,
    current: Appearance | undefined,
  ): { appearance?: Appearance; icon?: ProjectIcon } {
    const hasGlyph = value.icon !== undefined || value.color !== undefined;
    if (hasGlyph && value.image !== undefined)
      throw new AgentError("Pick an icon or upload a picture, not both");
    if (hasGlyph) {
      const appearance = parseAppearance(
        value.icon ?? current?.glyph,
        value.color ?? current?.color,
      );
      const png = this.render(appearance.glyph, appearance.color);
      return {
        appearance,
        icon: {
          override: `data:image/png;base64,${png.toString("base64")}`,
          color: appearance.color,
        },
      };
    }
    if (value.image === undefined) return {};
    return {
      icon: { override: parseImage(value.image), ...(current ? { color: current.color } : {}) },
      ...(current ? { appearance: current } : {}),
    };
  }

  // ---- create ---------------------------------------------------------------------------------

  /** `trustme.agent.create`: a folder, its entry and its rule, owned by the caller. */
  async create(person: Person, input: unknown) {
    const value = record(input) ?? {};
    const name = parseName(value.name);
    const model = value.model === undefined ? DEFAULT_MODEL : parseModel(value.model);
    const instructions =
      value.instructions === undefined ? "" : parseInstructions(value.instructions);
    const picture = this.picture(value, undefined);
    const doc = this.entryDoc();
    const known = record(doc.agents) ?? {};
    const ids = new Set(Object.values(known).map((entry) => record(entry)?.id));
    const { id, path } = claimFolder(this.agentsDir, name, (slug) => ids.has(slug));
    const reach: Reach = {
      browser: false,
      google: { gmail: false, calendar: false },
      messageAgents: [],
    };
    try {
      writeAtomic(
        join(path, "opencode.json"),
        JSON.stringify({ default_agent: id }, null, 2) + "\n",
      );
      if (instructions.trim()) writeAtomic(join(path, "AGENTS.md"), instructions);
      this.writeEntry(path, {
        id,
        name,
        model,
        instructions: "",
        permissions: defaultPermissions(reach),
        ...reach,
        ...(picture.appearance ? { appearance: picture.appearance } : {}),
        raw: {},
      });
      this.writeRow(path, { owner: person.id, sharedWith: [] });
    } catch (error) {
      // Nothing was announced: a half-made folder is left for the person to retry under a new name.
      this.options.log?.(`agent create failed in ${path}: ${(error as Error).message}`);
      throw error;
    }
    await this.register(path, name, picture.icon);
    this.options.changed();
    return {
      agent: {
        directory: path,
        name,
        ...(picture.icon ? { icon: picture.icon } : {}),
        owner: person.id,
        sharedWith: [] as string[],
        activity: { running: false, needsYou: 0, unread: 0 },
      },
    };
  }

  /** A failed registration leaves the agent made; its name and picture are set again by the next edit. */
  private async register(directory: string, name: string, icon: ProjectIcon | undefined) {
    try {
      await this.options.projects.register(directory, { name, ...(icon ? { icon } : {}) });
    } catch (error) {
      this.options.log?.(
        `project registration failed for ${directory}: ${(error as Error).message}`,
      );
    }
  }

  // ---- update ---------------------------------------------------------------------------------

  /** `trustme.agent.update`: the owner edits the agent's settings; people it is shared with can only chat with it. */
  async update(person: Person, input: unknown): Promise<{ settings: AgentSettingsView }> {
    const value = record(input) ?? {};
    const { directory, row } = this.editable(person, value.directory);
    if (row.owner !== person.id) throw new AgentError("Only the owner can change this agent");
    const entry = this.entryOf(directory);
    const name = value.name === undefined ? entry.name : parseName(value.name);
    const model = value.model === undefined ? entry.model : parseModel(value.model);
    const picture = this.picture(value, entry.appearance);
    const reach = parseReach(
      value,
      { browser: entry.browser, google: entry.google, messageAgents: entry.messageAgents },
      this.knownPeople(),
      (target) => this.messageable(person, directory, target),
    );
    const instructions =
      value.instructions === undefined ? undefined : parseInstructions(value.instructions);
    if (name !== entry.name || picture.icon)
      await this.options.projects.register(directory, {
        name,
        ...(picture.icon ? { icon: picture.icon } : {}),
      });
    const next: Entry = {
      ...entry,
      name,
      model,
      ...reach,
      permissions: withReach(entry.permissions, reach),
      ...(picture.appearance ? { appearance: picture.appearance } : {}),
    };
    if (instructions !== undefined) {
      if (entry.instructions) next.instructions = instructions;
      else writeAtomic(join(directory, "AGENTS.md"), instructions);
    }
    this.writeEntry(directory, next);
    this.options.changed();
    return { settings: this.view(person, directory, row) };
  }

  private messageable(person: Person, self: string, target: string): boolean {
    if (target === self) return false;
    const row = this.rows().get(target);
    return !!row && !row.archived && this.canEdit(person, row);
  }

  // ---- archive --------------------------------------------------------------------------------

  /** `trustme.agent.archive`: hides the agent for everyone, or brings it back; its files stay. Owner only. */
  archive(person: Person, input: unknown): { archived: boolean } {
    const value = record(input) ?? {};
    if (typeof value.directory !== "string") throw new AgentError("directory is required");
    if (typeof value.archived !== "boolean") throw new AgentError("archived must be true or false");
    const row = this.rows().get(value.directory);
    if (!this.canEdit(person, row)) throw new AgentError("No such agent");
    if (row.owner !== person.id) throw new AgentError("Only the owner can archive this agent");
    this.writeRow(value.directory, {
      archived: value.archived ? true : undefined,
      archivedAt: value.archived ? Date.now() : undefined,
    });
    this.options.changed();
    return { archived: value.archived };
  }
}
