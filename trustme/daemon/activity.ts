// Each agent's activity, as the daemon contract's AgentView.activity: its main conversation's last message, whether a
// turn runs there, how many permission requests and questions wait in the agent's sessions, and how many replies the
// caller hasn't read yet. Read state is each person's own (OpenCode's is shared by every client): <root>/daemon/reads.json
// keeps, per person and main session, the time they last read it. A person's first look at a conversation starts from
// OpenCode's shared read time, so nothing they had already seen turns unread.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export interface LastMessage {
  /** Plain text, at most 140 characters. */
  text: string;
  time: number;
  role: "user" | "assistant";
  /** The person who sent a user message, when a person did. */
  author?: string;
}

export interface AgentActivity {
  lastMessage?: LastMessage;
  running: boolean;
  needsYou: number;
  unread: number;
}

export const NO_ACTIVITY: AgentActivity = { running: false, needsYou: 0, unread: 0 };

export interface ActivityBackend {
  /** A session's newest messages first, at most `limit`; empty when OpenCode has no such session. */
  messages(sessionID: string, limit: number): Promise<unknown[]>;
  /** The sessions with a turn in progress. */
  running(): Promise<ReadonlySet<string>>;
  /** A session's folder and when someone last viewed it in OpenCode, or null when there is no such session. */
  session(sessionID: string): Promise<{ directory: string; viewed?: number } | null>;
  /** The session of each pending permission request and question among these sessions. */
  pending(sessions: { id: string; directory: string }[]): Promise<string[]>;
}

export interface ActivityAgent {
  directory: string;
  mainSessionId?: string;
}

export interface ActivityOptions {
  root: string;
  backend: ActivityBackend;
  /** Every agent's main session id. */
  mainSessions(): ReadonlySet<string>;
  /** Tells every app to refetch the agents list. */
  changed(): void;
  log(message: string): void;
  now?: () => number;
}

const TEXT_MAX = 140;
/** How far back a conversation is read: its unread count stops here. */
export const MESSAGES_READ = 50;
/** Bursts of events (a turn's text blocks, a run of permission requests) become one refetch. */
export const CHANGED_DELAY_MS = 750;
const RUN_EVENTS = new Set([
  "session.execution.started",
  "session.execution.succeeded",
  "session.execution.failed",
  "session.execution.interrupted",
  "session.text.ended",
]);
const ASK_EVENTS = new Set([
  "permission.asked",
  "permission.replied",
  "form.created",
  "form.replied",
  "form.cancelled",
]);
const FOLDERS_KEPT = 2_000;

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function finite(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** A message's text as one plain line: no code blocks, link targets or markdown marks; at most 140 characters. */
export function plainText(text: string): string {
  const flat = text
    .replace(/```[\s\S]*?(```|$)/g, " ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+[.)])\s+/gm, "")
    .replace(/(\*\*|__|`|~~)/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const characters = Array.from(flat);
  return characters.length > TEXT_MAX
    ? characters
        .slice(0, TEXT_MAX - 1)
        .join("")
        .trimEnd() + "…"
    : flat;
}

function assistantText(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => record(part))
    .filter((part) => part?.type === "text" && typeof part.text === "string")
    .map((part) => part!.text as string)
    .join("\n");
}

interface Summary {
  last?: LastMessage;
  /** When each reply was finished, newest first. */
  replies: number[];
  newest: number;
}

function userMessage(message: Record<string, unknown>, time: number): LastMessage | undefined {
  const text = typeof message.text === "string" ? plainText(message.text) : "";
  if (!text) return undefined;
  const author = record(record(message.metadata)?.trustme)?.author;
  return {
    text,
    time,
    role: "user",
    ...(typeof author === "string" && author ? { author } : {}),
  };
}

/** OpenCode 2.6 records an automation's prompt as a synthetic message (metadata.source "automation"). */
function isAutomationPrompt(message: Record<string, unknown>): boolean {
  return message.type === "synthetic" && record(message.metadata)?.source === "automation";
}

/** What the sidebar shows of a conversation, from its newest messages. */
export function summarize(rows: unknown[]): Summary {
  const summary: Summary = { replies: [], newest: 0 };
  for (const row of rows) {
    const message = record(row);
    const times = record(message?.time);
    const created = finite(times?.created);
    if (!message || created === undefined) continue;
    summary.newest = Math.max(summary.newest, created);
    // A user message, or an automation's prompt, which reads as a message nobody sent; other synthetic notes don't count.
    if (message.type === "user" || isAutomationPrompt(message)) {
      summary.last ??= userMessage(message, created);
      continue;
    }
    if (message.type !== "assistant") continue;
    const text = plainText(assistantText(message.content));
    if (!text) continue;
    summary.replies.push(finite(times?.completed) ?? created);
    summary.last ??= { text, time: created, role: "assistant" };
  }
  return summary;
}

class Reads {
  private data: Record<string, Record<string, number>> | undefined;
  constructor(readonly file: string) {}

  private load(): Record<string, Record<string, number>> {
    if (this.data) return this.data;
    const parsed = existsSync(this.file)
      ? record(JSON.parse(readFileSync(this.file, "utf8")))
      : undefined;
    const reads: Record<string, Record<string, number>> = {};
    for (const [person, sessions] of Object.entries(record(parsed?.reads) ?? {})) {
      const kept: Record<string, number> = {};
      for (const [session, at] of Object.entries(record(sessions) ?? {}))
        if (finite(at) !== undefined) kept[session] = at as number;
      reads[person] = kept;
    }
    this.data = reads;
    return reads;
  }

  get(person: string, session: string): number | undefined {
    return this.load()[person]?.[session];
  }

  set(entries: { person: string; session: string; at: number }[]) {
    if (entries.length === 0) return;
    const reads = this.load();
    for (const { person, session, at } of entries) {
      const sessions = (reads[person] ??= {});
      sessions[session] = Math.max(sessions[session] ?? 0, at);
    }
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    const temporary = `${this.file}.${process.pid}.tmp`;
    writeFileSync(temporary, JSON.stringify({ reads }, null, 2) + "\n", { mode: 0o600 });
    renameSync(temporary, this.file);
  }
}

function inside(folder: string, path: string): boolean {
  return path === folder || path.startsWith(folder + "/");
}

export class Activity {
  private readonly reads: Reads;
  private readonly summaries = new Map<string, Promise<Summary>>();
  private readonly folders = new Map<string, string | null>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly now: () => number;

  constructor(private readonly options: ActivityOptions) {
    this.reads = new Reads(join(options.root, "daemon", "reads.json"));
    this.now = options.now ?? Date.now;
  }

  private summary(sessionID: string): Promise<Summary> {
    const known = this.summaries.get(sessionID);
    if (known) return known;
    const reading = this.options.backend
      .messages(sessionID, MESSAGES_READ)
      .then(summarize)
      .catch((error: unknown) => {
        this.summaries.delete(sessionID);
        throw error;
      });
    this.summaries.set(sessionID, reading);
    return reading;
  }

  private async folder(sessionID: string): Promise<string | null> {
    if (this.folders.has(sessionID)) return this.folders.get(sessionID)!;
    const folder = (await this.options.backend.session(sessionID))?.directory ?? null;
    if (this.folders.size >= FOLDERS_KEPT) this.folders.delete(this.folders.keys().next().value!);
    this.folders.set(sessionID, folder);
    return folder;
  }

  /** Pending requests and questions per agent folder, among the running sessions. */
  private async waiting(
    agents: ActivityAgent[],
    running: ReadonlySet<string>,
  ): Promise<Map<string, number>> {
    const counts = new Map<string, number>();
    const sessions: { id: string; directory: string }[] = [];
    for (const id of running) {
      const folder = await this.folder(id);
      const agent = folder
        ? agents.find((candidate) => inside(candidate.directory, folder))
        : undefined;
      if (folder && agent) sessions.push({ id, directory: folder });
    }
    if (sessions.length === 0) return counts;
    const byId = new Map(sessions.map((session) => [session.id, session.directory]));
    for (const sessionID of await this.options.backend.pending(sessions)) {
      const folder = byId.get(sessionID);
      const agent = folder
        ? agents.find((candidate) => inside(candidate.directory, folder))
        : undefined;
      if (agent) counts.set(agent.directory, (counts.get(agent.directory) ?? 0) + 1);
    }
    return counts;
  }

  private async readSince(person: string, sessionID: string, summary: Summary) {
    const known = this.reads.get(person, sessionID);
    if (known !== undefined) return { at: known, seeded: false };
    const viewed = (await this.options.backend.session(sessionID))?.viewed;
    return { at: viewed ?? summary.newest, seeded: true };
  }

  /** Each agent's activity as `person` sees it. A part OpenCode can't answer now reads as none. */
  async of(person: string, agents: ActivityAgent[]): Promise<Map<string, AgentActivity>> {
    const running = await this.options.backend.running().catch((error: unknown) => {
      this.options.log(`Could not read running sessions: ${String(error)}`);
      return new Set<string>();
    });
    const waiting = await this.waiting(agents, running).catch((error: unknown) => {
      this.options.log(`Could not read pending requests: ${String(error)}`);
      return new Map<string, number>();
    });
    const seeds: { person: string; session: string; at: number }[] = [];
    const result = new Map<string, AgentActivity>();
    await Promise.all(
      agents.map(async (agent) => {
        const needsYou = waiting.get(agent.directory) ?? 0;
        const main = agent.mainSessionId;
        if (!main) {
          result.set(agent.directory, { running: false, needsYou, unread: 0 });
          return;
        }
        try {
          const summary = await this.summary(main);
          const read = await this.readSince(person, main, summary);
          if (read.seeded) seeds.push({ person, session: main, at: read.at });
          result.set(agent.directory, {
            ...(summary.last ? { lastMessage: summary.last } : {}),
            running: running.has(main),
            needsYou,
            unread: summary.replies.filter((at) => at > read.at).length,
          });
        } catch (error) {
          this.options.log(`Could not read ${main}'s messages: ${String(error)}`);
          result.set(agent.directory, { running: running.has(main), needsYou, unread: 0 });
        }
      }),
    );
    this.reads.set(seeds);
    return result;
  }

  /** The person has read the conversation up to now. */
  read(person: string, sessionID: string) {
    this.reads.set([{ person, session: sessionID, at: this.now() }]);
    this.schedule();
  }

  /** One OpenCode event, from the daemon's own stream: forgets what it changed and tells the apps when it matters. */
  observe(event: { type: string; data?: unknown }) {
    // A new stream may have missed events: every conversation is reread.
    if (event.type === "server.connected") this.summaries.clear();
    const sessionID = record(event.data)?.sessionID;
    if (typeof sessionID === "string") this.summaries.delete(sessionID);
    if (ASK_EVENTS.has(event.type)) this.schedule();
    else if (
      RUN_EVENTS.has(event.type) &&
      typeof sessionID === "string" &&
      this.options.mainSessions().has(sessionID)
    )
      this.schedule();
  }

  private schedule() {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.options.changed();
    }, CHANGED_DELAY_MS);
    this.timer.unref?.();
  }

  stop() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }
}
