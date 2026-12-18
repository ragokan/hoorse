// Legacy chat history into the Trustme instance as archived past chats (README "History").
//   - every conversation between two clears of an old thread becomes one archived chat in its agent's folder, rebuilt from
//     the old daemon's events: the people's messages with their authors, the replies, reasoning and tool calls
//   - each agent also gets one archived "Earlier history" chat, day by day, from the one-line history and run summaries,
//     which reach back before the full conversations were kept
// Several snapshot copies can be passed: each old copy holds only the conversations since the last clear, so together
// they hold more; for a row in several copies the last copy passed wins. Ids derive from the old rows, so a rerun
// imports nothing twice. --dry-run builds and counts without talking to the instance.
import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { OpenCode } from "@opencode/client/promise";
import { readManifest, readService } from "./apply";
import { canonicalPath, derivePersonIds, type UserRow } from "./plan";

/** A tool result's text kept in a past chat; longer ones are shortened. */
export const MAX_TOOL_TEXT = 4_000;

interface ThreadRow {
  id: string;
  agent_id: string;
  title: string | null;
  kind: string;
  engine: string | null;
}

interface EventRow {
  thread_id: string;
  seq: number;
  kind: string;
  payload: string;
  ts: number;
}

interface HistoryRow {
  id: string;
  agent_id: string;
  run_id: string | null;
  at: number | null;
  line: string;
}

interface RunRow {
  id: string;
  agent_id: string;
  trigger: string;
  status: string;
  queued_at: number;
  started_at: number | null;
  summary: string | null;
  acting_user_id: string | null;
}

export interface LegacyRows {
  agents: Array<{ id: string; slug: string }>;
  users: UserRow[];
  threads: ThreadRow[];
  events: EventRow[];
  history: HistoryRow[];
  runs: RunRow[];
}

const QUERIES: Record<
  keyof LegacyRows,
  { sql: string; key: (row: Record<string, unknown>) => string }
> = {
  agents: { sql: "select id, slug from agents", key: (row) => String(row.id) },
  users: {
    sql: "select id, email, common_name, name, role, avatar from users order by rowid",
    key: (row) => String(row.id),
  },
  threads: {
    sql: "select id, agent_id, title, kind, engine from threads",
    key: (row) => String(row.id),
  },
  events: {
    sql: "select thread_id, seq, kind, payload, ts from events",
    key: (row) => `${String(row.thread_id)}:${String(row.seq)}`,
  },
  history: {
    sql: "select id, agent_id, run_id, at, line from agent_history",
    key: (row) => String(row.id),
  },
  runs: {
    sql: "select id, agent_id, trigger, status, queued_at, started_at, summary, acting_user_id from runs",
    key: (row) => String(row.id),
  },
};

/** Reads snapshot copies of the old database (never the live one); a row in several copies takes the last copy's. */
export function readLegacyRows(paths: readonly string[]): LegacyRows {
  const merged = new Map<keyof LegacyRows, Map<string, Record<string, unknown>>>();
  for (const path of paths) {
    if (!existsSync(path)) throw new Error(`snapshot not found: ${path}`);
    const db = new Database(path, { readonly: true });
    try {
      for (const [table, query] of Object.entries(QUERIES) as Array<
        [keyof LegacyRows, (typeof QUERIES)[keyof LegacyRows]]
      >) {
        const rows = merged.get(table) ?? new Map<string, Record<string, unknown>>();
        for (const row of db.query(query.sql).all() as Array<Record<string, unknown>>)
          rows.set(query.key(row), row);
        merged.set(table, rows);
      }
    } finally {
      db.close();
    }
  }
  const values = <T>(table: keyof LegacyRows) => [...(merged.get(table)?.values() ?? [])] as T[];
  return {
    agents: values("agents"),
    users: values("users"),
    threads: values("threads"),
    events: values<EventRow>("events").sort((a, b) => a.seq - b.seq),
    history: values("history"),
    runs: values("runs"),
  };
}

// ---- ids ----

const ID_CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

/** OpenCode's id shape (time part, then 14 characters), with the old row's key in place of randomness. */
export function legacyId(
  prefix: "ses" | "msg",
  time: number,
  key: string,
  order: "ascending" | "descending",
): string {
  const current = BigInt(Math.max(0, Math.floor(time))) * 0x1000n + 1n;
  const value = order === "descending" ? ~current : current;
  const hex = Array.from({ length: 6 }, (_, index) =>
    Number((value >> BigInt(40 - 8 * index)) & 0xffn)
      .toString(16)
      .padStart(2, "0"),
  ).join("");
  const digest = createHash("sha256").update(`trustme-legacy:${key}`).digest();
  const tail = Array.from(digest.subarray(0, 14), (byte) => ID_CHARS[byte % 62]).join("");
  return `${prefix}_${hex}${tail}`;
}

// ---- messages ----

type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

export interface PastMessage {
  id: string;
  type: "user" | "assistant" | "idle";
  time: { created: number; completed?: number };
  [key: string]: Json | undefined;
}

export interface PastChat {
  key: string;
  kind: "chat" | "history";
  slug: string;
  directory: string;
  agent: string;
  id: string;
  title: string;
  created: number;
  updated: number;
  messages: PastMessage[];
  counts: { people: number; replies: number; tools: number };
}

export interface HistoryTarget {
  directory: string;
  agent: string;
}

interface PartDraft {
  type: "text" | "reasoning" | "tool";
  text: string;
  toolUseId?: string;
  name?: string;
  input?: Json;
  created?: number;
  result?: string;
  isError?: boolean;
  completed?: number;
}

interface AssistantDraft {
  key: string;
  created: number;
  completed?: number;
  model: string;
  finish?: string;
  parts: Map<number, PartDraft>;
  extra: string[];
}

function parse(payload: string): Record<string, Json> {
  const value: unknown = JSON.parse(payload);
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, Json>)
    : {};
}

const text = (value: Json | undefined) => (typeof value === "string" ? value : "");
const num = (value: Json | undefined) => (typeof value === "number" ? value : 0);

function shorten(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max)}\n… (shortened)`;
}

/** Old model names to a model reference; the instance only shows them. */
export function legacyModel(model: string): { providerID: string; id: string } {
  const colon = model.indexOf(":");
  if (colon > 0) return { providerID: model.slice(0, colon), id: model.slice(colon + 1) };
  return { providerID: "claude-agent", id: model || "unknown" };
}

const FINISH: Record<string, string> = {
  end_turn: "stop",
  stop: "stop",
  tool_use: "tool-calls",
  max_tokens: "length",
  refusal: "content-filter",
};

function attachmentNote(payload: Record<string, Json>): string {
  const files = payload.attachments;
  if (!Array.isArray(files) || files.length === 0) return "";
  const names = files.map((file) =>
    file !== null && typeof file === "object" && !Array.isArray(file)
      ? text(file.name) || text(file.filename) || "a file"
      : "a file",
  );
  return `\n\n[Attached: ${names.join(", ")}]`;
}

function toolPart(part: PartDraft): Json {
  const input =
    part.input !== null && typeof part.input === "object" && !Array.isArray(part.input)
      ? part.input
      : {};
  const time: Record<string, Json> = { created: part.created ?? 0 };
  if (part.completed !== undefined) time.completed = part.completed;
  const result = shorten(part.result ?? "", MAX_TOOL_TEXT);
  if (part.result !== undefined && !part.isError)
    return {
      type: "tool",
      id: part.toolUseId ?? "",
      name: part.name ?? "tool",
      executed: true,
      state: { status: "completed", input, content: [{ type: "text", text: result || "(empty)" }] },
      time,
    };
  return {
    type: "tool",
    id: part.toolUseId ?? "",
    name: part.name ?? "tool",
    executed: part.result !== undefined,
    state: {
      status: "error",
      input,
      error: {
        type: part.result === undefined ? "interrupted" : "tool",
        message: part.result === undefined ? "No result was recorded" : result || "Error",
      },
    },
    time,
  };
}

function finishAssistant(draft: AssistantDraft, agent: string): PastMessage | undefined {
  const content: Json[] = [];
  for (const index of [...draft.parts.keys()].sort((a, b) => a - b)) {
    const part = draft.parts.get(index);
    if (!part) continue;
    if (part.type === "tool") content.push(toolPart(part));
    else if (part.text.trim()) content.push({ type: part.type, text: part.text });
  }
  for (const line of draft.extra) content.push({ type: "text", text: line });
  if (content.length === 0) return undefined;
  const message: PastMessage = {
    id: legacyId("msg", draft.created, draft.key, "ascending"),
    type: "assistant",
    time: { created: draft.created, completed: draft.completed ?? draft.created },
    agent,
    model: legacyModel(draft.model),
    content,
  };
  const finish = draft.finish === undefined ? undefined : FINISH[draft.finish];
  if (finish !== undefined) message.finish = finish;
  return message;
}

interface SegmentContext {
  thread: ThreadRow;
  target: HistoryTarget;
  personIdByUser: ReadonlyMap<string, string>;
}

/** One conversation between clears: its events in order, rebuilt into messages. */
class Segment {
  readonly order: Array<PastMessage | AssistantDraft> = [];
  private readonly drafts = new Map<string, AssistantDraft>();
  private readonly tools = new Map<string, PartDraft>();
  private latest: AssistantDraft | undefined;
  first = 0;
  last = 0;

  constructor(private readonly context: SegmentContext) {}

  private draft(messageId: string, ts: number): AssistantDraft {
    let draft = this.drafts.get(messageId);
    if (!draft) {
      draft = {
        key: `${this.context.thread.id}:assistant:${messageId}`,
        created: ts,
        model: "",
        parts: new Map(),
        extra: [],
      };
      this.drafts.set(messageId, draft);
      this.order.push(draft);
    }
    this.latest = draft;
    return draft;
  }

  private part(draft: AssistantDraft, index: number, type: PartDraft["type"]): PartDraft {
    let part = draft.parts.get(index);
    if (!part) {
      part = { type, text: "" };
      draft.parts.set(index, part);
    }
    return part;
  }

  add(event: EventRow): void {
    if (this.first === 0) this.first = event.ts;
    this.last = Math.max(this.last, event.ts);
    const payload = parse(event.payload);
    if (event.kind === "user_message") return this.user(event, payload);
    if (event.kind === "tool_result") return this.result(event, payload);
    if (event.kind === "file_shared") return this.shared(payload);
    const messageId = text(payload.messageId);
    if (!messageId) return;
    const draft = this.draft(messageId, event.ts);
    const index = num(payload.index);
    switch (event.kind) {
      case "assistant_started":
        draft.model = text(payload.model);
        break;
      case "text_delta":
      case "reasoning_delta": {
        const part = this.part(draft, index, event.kind === "text_delta" ? "text" : "reasoning");
        part.text += text(payload.delta);
        break;
      }
      case "text_completed":
      case "reasoning_completed": {
        const part = this.part(
          draft,
          index,
          event.kind === "text_completed" ? "text" : "reasoning",
        );
        part.text = text(payload.text);
        break;
      }
      case "tool_call": {
        const part = this.part(draft, index, "tool");
        part.toolUseId = text(payload.toolUseId);
        part.name = text(payload.name);
        part.input = payload.input ?? {};
        part.created = event.ts;
        this.tools.set(part.toolUseId, part);
        break;
      }
      case "assistant_completed":
        draft.completed = event.ts;
        draft.finish = text(payload.stopReason) || undefined;
        break;
      default:
        break;
    }
  }

  private user(event: EventRow, payload: Record<string, Json>): void {
    const author =
      payload.author !== null &&
      typeof payload.author === "object" &&
      !Array.isArray(payload.author)
        ? payload.author
        : {};
    const person =
      author.type === "user" ? this.context.personIdByUser.get(text(author.userId)) : undefined;
    const trustme: Record<string, Json> = {};
    if (person !== undefined) trustme.author = person;
    else if (text(author.type))
      trustme.legacyAuthor = { type: text(author.type), name: text(author.name) };
    this.latest = undefined;
    this.order.push({
      id: legacyId("msg", event.ts, `${this.context.thread.id}:user:${event.seq}`, "ascending"),
      type: "user",
      time: { created: event.ts },
      text: text(payload.text) + attachmentNote(payload),
      metadata: { trustme },
    });
  }

  private result(event: EventRow, payload: Record<string, Json>): void {
    const part = this.tools.get(text(payload.toolUseId));
    if (!part) return;
    part.result = text(payload.result);
    part.isError = payload.isError === true;
    part.completed = event.ts;
  }

  private shared(payload: Record<string, Json>): void {
    const file = payload.file;
    const name =
      file !== null && typeof file === "object" && !Array.isArray(file)
        ? text(file.name) || text(file.path)
        : "";
    if (name && this.latest) this.latest.extra.push(`Shared file: ${name}`);
  }

  messages(): PastMessage[] {
    const out: PastMessage[] = [];
    for (const entry of this.order) {
      if ("type" in entry) out.push(entry);
      else {
        const message = finishAssistant(entry, this.context.target.agent);
        if (message) out.push(message);
      }
    }
    return out;
  }
}

// ---- titles ----

function dayLabel(time: number, timeZone?: string): string {
  return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone }).format(
    time,
  );
}

/** "6 Dec", "6–7 Dec" or "30 Nov – 2 Dec". */
export function dateRange(from: number, to: number, timeZone?: string): string {
  const start = dayLabel(from, timeZone);
  const end = dayLabel(to, timeZone);
  if (start === end) return start;
  const [startDay, startMonth] = start.split(" ");
  const [endDay, endMonth] = end.split(" ");
  return startMonth === endMonth ? `${startDay}–${endDay} ${endMonth}` : `${start} – ${end}`;
}

// ---- building ----

export interface BuildOptions {
  targets: ReadonlyMap<string, HistoryTarget>;
  timeZone?: string;
}

function countParts(messages: readonly PastMessage[]): PastChat["counts"] {
  let people = 0;
  let replies = 0;
  let tools = 0;
  for (const message of messages) {
    if (message.type === "user") people++;
    else if (message.type === "assistant") {
      replies++;
      const content = Array.isArray(message.content) ? message.content : [];
      tools += content.filter(
        (part) =>
          part !== null && typeof part === "object" && !Array.isArray(part) && part.type === "tool",
      ).length;
    }
  }
  return { people, replies, tools };
}

/**
 * Ends each turn a message starts with an idle message, as OpenCode does when a turn finishes: without one the timeline
 * shows the last turn as still running. Its time sits after the turn's last message and before the next message, so
 * its id sorts there too.
 */
function withTurnEnds(messages: readonly PastMessage[], key: string): PastMessage[] {
  const out: PastMessage[] = [];
  let open = false;
  let end = 0;
  let turn = 0;
  const close = (next?: PastMessage) => {
    const last = out.at(-1);
    if (!open || !last) return;
    const before = next ? next.time.created - 1 : Number.POSITIVE_INFINITY;
    const at = Math.max(last.time.created + 1, Math.min(end + 1, before));
    out.push({
      id: legacyId("msg", at, `${key}:idle:${turn}`, "ascending"),
      type: "idle",
      outcome: "succeeded",
      time: { created: at },
    });
    open = false;
  };
  for (const message of messages) {
    if (message.type === "user") {
      close(message);
      open = true;
      turn++;
      end = 0;
    }
    end = Math.max(end, message.time.completed ?? message.time.created);
    out.push(message);
  }
  close();
  return out;
}

function chatsOfThread(
  thread: ThreadRow,
  events: readonly EventRow[],
  context: SegmentContext,
  slug: string,
  timeZone?: string,
): PastChat[] {
  const chats: PastChat[] = [];
  let segment = new Segment(context);
  let index = 0;
  const close = () => {
    const messages = segment.messages();
    if (messages.some((message) => message.type === "user" || message.type === "assistant")) {
      const created = messages[0]?.time.created ?? segment.first;
      const updated = Math.max(segment.last, messages.at(-1)?.time.completed ?? 0);
      const range = dateRange(created, updated, timeZone);
      const name = thread.kind === "thread" && thread.title ? thread.title : "Earlier chat";
      const key = `chat:${thread.id}:${index}`;
      chats.push({
        key,
        kind: "chat",
        slug,
        directory: context.target.directory,
        agent: context.target.agent,
        id: legacyId("ses", created, key, "descending"),
        title: `${name} · ${range}`,
        created,
        updated,
        messages: withTurnEnds(messages, key),
        counts: countParts(messages),
      });
    }
    index++;
    segment = new Segment(context);
  };
  for (const event of events) {
    if (event.kind === "thread_cleared") {
      close();
      continue;
    }
    segment.add(event);
  }
  close();
  return chats;
}

const WHO: Record<string, string> = {
  schedule: "Scheduled",
  agent: "Another agent",
  answer: "Answer",
  subagent: "Subagent",
};

interface HistoryEntry {
  at: number;
  who: string;
  line: string;
}

/** The agent's runs (their one-line history, else their summary) and its history lines without a run. */
function historyEntries(agentId: string, rows: LegacyRows): HistoryEntry[] {
  const names = new Map(rows.users.map((user) => [user.id, user.name]));
  const lines = new Map(
    rows.history.filter((row) => row.run_id).map((row) => [row.run_id, row.line]),
  );
  const entries: HistoryEntry[] = [];
  for (const run of rows.runs) {
    if (run.agent_id !== agentId) continue;
    const line = (lines.get(run.id) ?? run.summary ?? "").trim();
    if (!line) continue;
    const who =
      run.trigger === "user"
        ? (names.get(run.acting_user_id ?? "") ?? "Someone")
        : (WHO[run.trigger] ?? run.trigger);
    entries.push({ at: run.started_at ?? run.queued_at, who, line });
  }
  const runIds = new Set(rows.runs.map((run) => run.id));
  for (const row of rows.history) {
    const orphan = !row.run_id || !runIds.has(row.run_id);
    if (row.agent_id === agentId && orphan && row.at !== null)
      entries.push({ at: row.at, who: "", line: row.line.trim() });
  }
  return entries.sort((a, b) => a.at - b.at);
}

/** One reply per day of the agent's history. */
function historyMessages(
  key: string,
  agent: string,
  entries: readonly HistoryEntry[],
  timeZone?: string,
): PastMessage[] {
  const days = new Map<string, HistoryEntry[]>();
  const dayKey = new Intl.DateTimeFormat("en-CA", { timeZone });
  for (const entry of entries) {
    const day = dayKey.format(entry.at);
    const list = days.get(day) ?? [];
    list.push(entry);
    days.set(day, list);
  }
  const heading = new Intl.DateTimeFormat("en-GB", {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone,
  });
  const clock = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", timeZone });
  const messages: PastMessage[] = [];
  for (const [day, list] of days) {
    const first = list[0]?.at ?? 0;
    const body = list
      .map((entry) => {
        const who = entry.who ? ` · ${entry.who}` : "";
        return `- ${clock.format(entry.at)}${who} · ${entry.line.replace(/\s+/g, " ")}`;
      })
      .join("\n");
    messages.push({
      id: legacyId("msg", first, `${key}:${day}`, "ascending"),
      type: "assistant",
      time: { created: first, completed: list.at(-1)?.at ?? first },
      agent,
      model: legacyModel(""),
      content: [{ type: "text", text: `**${heading.format(first)}**\n\n${body}` }],
      finish: "stop",
    });
  }
  return messages;
}

function historyChat(
  agentId: string,
  slug: string,
  target: HistoryTarget,
  rows: LegacyRows,
  timeZone?: string,
): PastChat | undefined {
  const entries = historyEntries(agentId, rows);
  if (entries.length === 0) return undefined;
  const key = `history:${agentId}`;
  const messages = historyMessages(key, target.agent, entries, timeZone);
  const created = entries[0]?.at ?? 0;
  const updated = entries.at(-1)?.at ?? created;
  return {
    key,
    kind: "history",
    slug,
    directory: target.directory,
    agent: target.agent,
    id: legacyId("ses", created, key, "descending"),
    title: `Earlier history · ${dateRange(created, updated, timeZone)}`,
    created,
    updated,
    messages,
    counts: { people: 0, replies: messages.length, tools: 0 },
  };
}
/** Every past chat for the agents that have a target folder; agents without one are left out. */
export function buildPastChats(rows: LegacyRows, options: BuildOptions): PastChat[] {
  const personIdByUser = derivePersonIds(rows.users);
  const slugById = new Map(rows.agents.map((agent) => [agent.id, agent.slug]));
  const eventsByThread = new Map<string, EventRow[]>();
  for (const event of rows.events) {
    const list = eventsByThread.get(event.thread_id) ?? [];
    list.push(event);
    eventsByThread.set(event.thread_id, list);
  }
  const chats: PastChat[] = [];
  for (const thread of rows.threads) {
    const slug = slugById.get(thread.agent_id);
    const target = slug === undefined ? undefined : options.targets.get(slug);
    if (slug === undefined || !target) continue;
    const events = eventsByThread.get(thread.id) ?? [];
    chats.push(
      ...chatsOfThread(thread, events, { thread, target, personIdByUser }, slug, options.timeZone),
    );
  }
  for (const agent of rows.agents) {
    const target = options.targets.get(agent.slug);
    if (!target) continue;
    const chat = historyChat(agent.id, agent.slug, target, rows, options.timeZone);
    if (chat) chats.push(chat);
  }
  return chats.sort((a, b) => a.slug.localeCompare(b.slug) || a.created - b.created);
}

// ---- importing ----

export interface ImportOutcome {
  imported: string[];
  existing: string[];
}

type InstanceClient = ReturnType<typeof OpenCode.make>;

async function exists(client: InstanceClient, sessionID: string): Promise<boolean> {
  try {
    await client.session.get({ sessionID });
    return true;
  } catch (error) {
    if (/not found/i.test(String(error))) return false;
    throw error;
  }
}

/** Imports each chat once, archived, in its agent's folder; a chat whose id is already there is left as it is. */
export async function importPastChats(
  client: InstanceClient,
  chats: readonly PastChat[],
  options: { archivedAt?: number; log?: (line: string) => void } = {},
): Promise<ImportOutcome> {
  const outcome: ImportOutcome = { imported: [], existing: [] };
  const projects = new Map<string, string>();
  for (const chat of chats) {
    if (await exists(client, chat.id)) {
      outcome.existing.push(chat.id);
      continue;
    }
    let projectID = projects.get(chat.directory);
    if (projectID === undefined) {
      const location = await client.location.get({ location: { directory: chat.directory } });
      projectID = location.project.id;
      projects.set(chat.directory, projectID);
    }
    await client.experimental.session.import({
      info: {
        id: chat.id,
        projectID,
        agent: chat.agent,
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        outcome: "succeeded",
        time: {
          created: chat.created,
          updated: chat.updated,
          archived: options.archivedAt ?? chat.updated,
        },
        title: chat.title,
        metadata: { trustme: { legacy: chat.key } },
        location: { directory: chat.directory },
      },
      messages: chat.messages as unknown as Json[],
      location: { directory: chat.directory },
    });
    outcome.imported.push(chat.id);
    options.log?.(`imported ${chat.slug} "${chat.title}" (${chat.messages.length} messages)`);
  }
  return outcome;
}

// ---- report and export ----

export function formatChats(chats: readonly PastChat[]): string {
  const lines = [
    "agent | past chats | person messages | replies | tool calls | earlier history days",
  ];
  const slugs = [...new Set(chats.map((chat) => chat.slug))];
  for (const slug of slugs) {
    const own = chats.filter((chat) => chat.slug === slug);
    const conversations = own.filter((chat) => chat.kind === "chat");
    const sum = (field: keyof PastChat["counts"]) =>
      conversations.reduce((total, chat) => total + chat.counts[field], 0);
    const days = own.find((chat) => chat.kind === "history")?.messages.length ?? 0;
    lines.push(
      `${slug} | ${conversations.length} | ${sum("people")} | ${sum("replies")} | ${sum("tools")} | ${days}`,
    );
  }
  return lines.join("\n");
}

/** Each agent's earlier history as Markdown, files 0600 in a 0700 folder. */
export function exportHistory(chats: readonly PastChat[], dir: string): string[] {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const written: string[] = [];
  for (const chat of chats) {
    if (chat.kind !== "history") continue;
    const body = chat.messages
      .map((message) => {
        const content = Array.isArray(message.content) ? message.content : [];
        const first = content[0];
        return first !== null && typeof first === "object" && !Array.isArray(first)
          ? text(first.text)
          : "";
      })
      .join("\n\n");
    const file = join(dir, `${chat.slug}.md`);
    writeFileSync(file, `# ${chat.title}\n\n${body}\n`, { mode: 0o600 });
    chmodSync(file, 0o600);
    written.push(file);
  }
  return written;
}

/** The manifest's agents as import targets, keyed by slug. */
export function targetsFromManifest(root: string): Map<string, HistoryTarget> {
  const manifest = readManifest(root);
  return new Map(
    manifest.agents.map((agent) => [
      agent.slug,
      { directory: canonicalPath(agent.directory), agent: agent.id },
    ]),
  );
}

interface CliArgs {
  snapshots: string[];
  root: string;
  dryRun: boolean;
  exportDir?: string;
}

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = { snapshots: [], root: join(homedir(), ".trustme"), dryRun: false };
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]!;
    const next = () => {
      const value = argv[++index];
      if (!value) throw new Error(`${arg} needs a value`);
      return value;
    };
    if (arg === "--snapshot") args.snapshots.push(next());
    else if (arg === "--root") args.root = next();
    else if (arg === "--export") args.exportDir = next();
    else if (arg === "--dry-run") args.dryRun = true;
    else if (arg === "--help" || arg === "-h") {
      console.log(
        "usage: bun trustme/migrate/history.ts --snapshot <sqlite copy>... [--root ~/.trustme] [--export <dir>] [--dry-run]",
      );
      process.exit(0);
    } else throw new Error(`unknown argument ${arg}`);
  }
  if (args.snapshots.length === 0) throw new Error("--snapshot <sqlite copy> is required");
  return args;
}

if (import.meta.main) {
  try {
    const args = parseArgs(process.argv.slice(2));
    const chats = buildPastChats(readLegacyRows(args.snapshots), {
      targets: targetsFromManifest(args.root),
    });
    console.log(formatChats(chats));
    if (args.exportDir && !args.dryRun)
      for (const file of exportHistory(chats, args.exportDir)) console.log(`wrote ${file}`);
    if (!args.dryRun) {
      const service = readService(args.root);
      const client = OpenCode.make({
        baseUrl: service.baseUrl,
        headers: {
          authorization: `Basic ${Buffer.from(`opencode:${service.password}`).toString("base64")}`,
        },
      });
      const outcome = await importPastChats(client, chats, { log: (line) => console.log(line) });
      console.log(`imported ${outcome.imported.length}, already there ${outcome.existing.length}`);
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
