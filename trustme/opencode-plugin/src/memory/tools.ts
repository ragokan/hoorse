// memory_search, memory_read, memory_add, memory_update and memory_remove (docs/trustme.md#memory): the agent's own
// memories, shared by everyone who can use the agent, and the memories of the person who started the turn, private to
// that person. They work only in an agent's folder; a turn no person started has the agent's memories only.
import type { Plugin } from "@opencode/plugin";
import type { Info, ToolContext } from "@opencode/plugin/promise/tool";
import { isAgentFolder } from "../settings/agents";
import { resolveAuthor } from "../settings/author";
import type { TrustmeToolsOptions } from "../settings/options";
import {
  addEntry,
  agentPlace,
  changeEntry,
  checkFileName,
  listEntries,
  MAX_MEMORY_TEXT,
  type MemoryEntry,
  type MemoryPlace,
  type MemoryScope,
  personPlace,
  readMemoryFile,
  searchEntries,
  withIds,
} from "./store";

const MAX_READ = 60_000;
const NO_PERSON = "This turn wasn't started by a person, so personal memories aren't available.";
const SCOPES =
  "agent: this agent's memories, shared by everyone who uses the agent. person: the memories of the person who started this turn, private to them.";

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const reply = (text: string) => ({ content: [{ type: "text" as const, text }] });

const stringField = (input: unknown, key: string): string | undefined => {
  const value = isObject(input) ? input[key] : undefined;
  return typeof value === "string" ? value : undefined;
};

function scopeField(input: unknown, fallback?: MemoryScope | "all"): MemoryScope | "all" {
  const value = stringField(input, "scope") ?? fallback;
  if (value === "agent" || value === "person" || value === "all") return value;
  throw new Error("Give scope: agent or person.");
}

const line = (entry: MemoryEntry) =>
  `[${entry.id}] (${entry.scope}, ${entry.file}) ` +
  [entry.date, entry.source].filter(Boolean).join(" · ") +
  (entry.date || entry.source ? ": " : "") +
  entry.text;

const scopeSchema = (values: readonly string[], text: string) => ({
  type: "string",
  enum: values,
  description: text,
});

const idSchema = {
  type: "string",
  minLength: 1,
  maxLength: 64,
  description: "The memory's id, from memory_search or memory_read.",
} as const;
const textSchema = {
  type: "string",
  minLength: 1,
  maxLength: MAX_MEMORY_TEXT,
  description: "One lasting fact, preference or plan, in one line.",
} as const;

const object = (properties: Record<string, unknown>, required: string[]) =>
  ({
    type: "object",
    properties,
    required,
    additionalProperties: false,
  }) as unknown as Info["input"];

export function createMemoryTools(ctx: Plugin.Context, options: TrustmeToolsOptions): Info[] {
  const agentDir = ctx.location.directory;

  /** The agent's memories; refuses outside an agent's folder. */
  async function agentOnly(): Promise<MemoryPlace> {
    if (!(await isAgentFolder(options, agentDir)))
      throw new Error("Memories work only in an agent's own folder.");
    return agentPlace(agentDir);
  }

  /** The memories of the person who started the turn; undefined for a turn no person started. */
  async function personFor(context: ToolContext): Promise<MemoryPlace | undefined> {
    if (options.root === undefined) return undefined;
    const person = await resolveAuthor(ctx, context.sessionID);
    return person === undefined ? undefined : personPlace(options.root, person);
  }

  async function placeOf(scope: MemoryScope, context: ToolContext): Promise<MemoryPlace> {
    const agent = await agentOnly();
    if (scope === "agent") return agent;
    const person = await personFor(context);
    if (!person) throw new Error(NO_PERSON);
    return person;
  }

  const holds = async (place: MemoryPlace, id: string) =>
    (await listEntries(place)).some((entry) => entry.id === id);

  /** The place holding the entry `id`: the agent's or, in a person's turn, that person's. */
  async function placeWith(id: string, context: ToolContext): Promise<MemoryPlace> {
    const agent = await agentOnly();
    if (await holds(agent, id)) return agent;
    const person = await personFor(context);
    if (person && (await holds(person, id))) return person;
    throw new Error("No memory has that id any more; search again for its current id.");
  }

  const search: Info = {
    name: "memory_search",
    description:
      "Search memories by words; every word must match, ignoring case and accents. Returns each memory's id for memory_update and memory_remove. " +
      SCOPES +
      " all (the default) searches both.",
    input: object(
      {
        query: { type: "string", minLength: 1, maxLength: 500, description: "Words to look for." },
        scope: scopeSchema(["agent", "person", "all"], "Which memories to search (default all)."),
      },
      ["query"],
    ),
    async execute(input: unknown, context: ToolContext) {
      const scope = scopeField(input, "all");
      const agent = await agentOnly();
      const person = scope === "agent" ? undefined : await personFor(context);
      if (scope === "person" && !person) throw new Error(NO_PERSON);
      const searched = [...(scope === "person" ? [] : [agent]), ...(person ? [person] : [])];
      const results = await searchEntries(searched, stringField(input, "query") ?? "");
      return reply(results.length === 0 ? "No memories match." : results.map(line).join("\n"));
    },
  };

  const read: Info = {
    name: "memory_read",
    description:
      "Read a memory file, each memory with its id. " +
      SCOPES +
      " For agent, file names a file in memory/ (default MEMORY.md).",
    input: object(
      {
        scope: scopeSchema(["agent", "person"], "Whose memories to read."),
        file: {
          type: "string",
          maxLength: 200,
          description: "For agent: a file in memory/, such as MEMORY.md.",
        },
      },
      ["scope"],
    ),
    async execute(input: unknown, context: ToolContext) {
      const scope = scopeField(input);
      if (scope === "all") throw new Error("Give scope: agent or person.");
      const place = await placeOf(scope, context);
      const requested = stringField(input, "file");
      const file = scope === "agent" && requested ? checkFileName(requested) : place.main;
      const content = await readMemoryFile(place, file);
      if (content === undefined || content.trim() === "")
        return reply(`There are no ${scope} memories in ${file} yet.`);
      const shown = withIds(place, file, content);
      return reply(
        shown.length > MAX_READ ? shown.slice(0, MAX_READ) + "\n[cut: search for the rest]" : shown,
      );
    },
  };

  const add: Info = {
    name: "memory_add",
    description:
      "Save one lasting fact, preference or plan; never a log of the conversation. Use scope person for what is about or for the person who started this turn (private to them), and agent for what everyone who uses this agent should know. Search first, and update an existing memory instead of adding a near-duplicate.",
    input: object(
      { scope: scopeSchema(["agent", "person"], "Where it belongs."), text: textSchema },
      ["scope", "text"],
    ),
    async execute(input: unknown, context: ToolContext) {
      const scope = scopeField(input);
      if (scope === "all") throw new Error("Give scope: agent or person.");
      const entry = await addEntry(
        await placeOf(scope, context),
        stringField(input, "text") ?? "",
        "manual",
      );
      return reply(`Saved as [${entry.id}] in the ${scope} memories.`);
    },
  };

  const update: Info = {
    name: "memory_update",
    description: "Replace a memory's text by its id; its date becomes today.",
    input: object({ id: idSchema, text: textSchema }, ["id", "text"]),
    async execute(input: unknown, context: ToolContext) {
      const id = stringField(input, "id") ?? "";
      const entry = await changeEntry(
        await placeWith(id, context),
        id,
        stringField(input, "text") ?? "",
        "manual",
      );
      return reply(entry ? `Updated; its id is now [${entry.id}].` : "Updated.");
    },
  };

  const remove: Info = {
    name: "memory_remove",
    description: "Remove a memory by its id, when it is wrong or no longer true.",
    input: object({ id: idSchema }, ["id"]),
    async execute(input: unknown, context: ToolContext) {
      const id = stringField(input, "id") ?? "";
      await changeEntry(await placeWith(id, context), id, undefined, "manual");
      return reply("Removed.");
    },
  };

  return [search, read, add, update, remove];
}
