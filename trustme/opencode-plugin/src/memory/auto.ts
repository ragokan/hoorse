// Automatic memories (docs/trustme.md#memory): when an agent's chat has been quiet for a while after a person's
// messages, one side request in the chat's own context (session.generate, not shown in the chat) picks out lasting
// facts from the messages since the last check, and they are saved with source "automatic". A chat with many new
// messages is checked at once, so a long conversation is covered before compaction summarizes it.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Plugin } from "@opencode/plugin";
import { isRecord } from "../record";
import { isAgentFolder } from "../settings/agents";
import { authorFromMetadata, startsTurn } from "../settings/author";
import type { TrustmeToolsOptions } from "../settings/options";
import {
  addEntry,
  agentPlace,
  foldText,
  listEntries,
  type MemoryPlace,
  personPlace,
} from "./store";

/** Quiet time after a turn before a chat is checked. */
export const QUIET_MS = 3 * 60_000;
/** New messages that make a check run without waiting for quiet. */
export const BURST_MESSAGES = 12;
const MAX_PROMPT_TEXT = 12_000;
const MAX_NEW = 5;
const MAX_SESSIONS = 1_000;

interface ChatMessage {
  type?: unknown;
  metadata?: unknown;
  time?: { created?: unknown };
  text?: unknown;
  content?: unknown;
}

export interface Candidate {
  scope: "agent" | "person";
  person?: string;
  text: string;
}

async function canonical(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch {
    // A folder that can't be resolved is compared as given.
    return path;
  }
}

const created = (message: ChatMessage) =>
  typeof message.time?.created === "number" ? message.time.created : 0;

function messageText(message: ChatMessage): string {
  // A user message or an automation's prompt (OpenCode 2.6 records it as a synthetic message).
  if (startsTurn(message)) return typeof message.text === "string" ? message.text : "";
  if (message.type !== "assistant" || !Array.isArray(message.content)) return "";
  return message.content
    .map((part: { type?: unknown; text?: unknown }) =>
      part?.type === "text" && typeof part.text === "string" ? part.text : "",
    )
    .filter(Boolean)
    .join("\n");
}

/** The prompt for the messages since the last check, newest kept within the cap; undefined when no person wrote. */
export function memoryPrompt(messages: readonly ChatMessage[]): string | undefined {
  const lines: string[] = [];
  let personWrote = false;
  for (const message of messages) {
    const text = messageText(message).trim();
    if (!text) continue;
    if (startsTurn(message)) {
      const author = authorFromMetadata(message.metadata);
      if (author !== undefined) personWrote = true;
      lines.push(`[${author ?? "not a person"}] ${text}`);
    } else lines.push(`[assistant] ${text}`);
  }
  if (!personWrote) return undefined;
  let shown = lines.join("\n\n");
  if (shown.length > MAX_PROMPT_TEXT) shown = "…" + shown.slice(shown.length - MAX_PROMPT_TEXT);
  return [
    "Memory check, not a message to answer. Below are this chat's newest messages. Pick out lasting facts,",
    "preferences and plans worth remembering after this chat. Skip what your memories already hold, small talk,",
    "one-off requests and records of what was done. Use scope person for what is about or for one person, with",
    "their id from the brackets, and scope agent for what everyone who uses this agent should know. Reply with JSON only:",
    '{"memories":[{"scope":"agent"|"person","person":"<id for person>","text":"<one line>"}]}, at most',
    `${MAX_NEW}, or {"memories":[]}.`,
    "",
    shown,
  ].join("\n");
}

/** The candidates in a reply; anything malformed is dropped, a person must be one who wrote. */
export function parseCandidates(reply: string, people: ReadonlySet<string>): Candidate[] {
  const start = reply.indexOf("{");
  const end = reply.lastIndexOf("}");
  if (start < 0 || end <= start) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(reply.slice(start, end + 1));
  } catch {
    // Not JSON: the check saves nothing this time.
    return [];
  }
  const list = isRecord(parsed) ? parsed.memories : undefined;
  if (!Array.isArray(list)) return [];
  const found: Candidate[] = [];
  for (const item of list.slice(0, MAX_NEW)) {
    const text = typeof item?.text === "string" ? item.text.replace(/\s+/g, " ").trim() : "";
    if (!text || text.length > 1_000) continue;
    if (item.scope === "agent") found.push({ scope: "agent", text });
    else if (item.scope === "person" && typeof item.person === "string" && people.has(item.person))
      found.push({ scope: "person", person: item.person, text });
  }
  return found;
}

/**
 * Per chat, the creation time of the newest message already checked. Every agent's plugin keeps the one file, all in one
 * process, so a write reads it again and nothing runs in between.
 */
class Checkpoints {
  constructor(private readonly path: string) {}

  get(sessionID: string): number {
    return this.all()[sessionID] ?? 0;
  }

  set(sessionID: string, time: number) {
    const { [sessionID]: _, ...others } = this.all();
    const kept = Object.entries(others).slice(1 - MAX_SESSIONS);
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    const next = this.path + ".next";
    writeFileSync(next, JSON.stringify(Object.fromEntries([...kept, [sessionID, time]])), {
      mode: 0o600,
    });
    renameSync(next, this.path);
  }

  private all(): Record<string, number> {
    try {
      return JSON.parse(readFileSync(this.path, "utf8"));
    } catch {
      // No file yet, or an unreadable one: every chat starts unchecked.
      return {};
    }
  }
}

export interface AutoMemory {
  /** Checks one chat now; resolves when its memories are saved. */
  check(sessionID: string): Promise<number>;
  dispose(): Promise<void>;
}

export async function registerAutoMemory(
  ctx: Plugin.Context,
  options: TrustmeToolsOptions,
  log: (message: string) => void = (message) => console.warn(message),
): Promise<AutoMemory | undefined> {
  const root = options.root;
  if (root === undefined) return undefined;
  const agentDir = ctx.location.directory;
  const checkpoints = new Checkpoints(join(root, "memory", "automatic.json"));
  const quietMs = options.memoryQuietMs ?? QUIET_MS;
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const running = new Map<string, Promise<number>>();

  const save = async (candidate: Candidate): Promise<boolean> => {
    const place: MemoryPlace =
      candidate.scope === "agent" || candidate.person === undefined
        ? agentPlace(agentDir)
        : personPlace(root, candidate.person);
    const folded = foldText(candidate.text);
    if ((await listEntries(place)).some((entry) => foldText(entry.text) === folded)) return false;
    await addEntry(place, candidate.text, "automatic");
    return true;
  };

  /** A top-level chat in this agent's folder; hooks may see every location's sessions. */
  async function ownChat(sessionID: string): Promise<boolean> {
    const session = await ctx.session.get({ sessionID });
    if (session.parentID !== undefined) return false;
    if ((await canonical(session.location.directory)) !== (await canonical(agentDir))) return false;
    return isAgentFolder(options, agentDir);
  }

  async function run(sessionID: string): Promise<number> {
    if (!(await ownChat(sessionID))) return 0;
    const messages: readonly ChatMessage[] = await ctx.session.context({ sessionID });
    const since = checkpoints.get(sessionID);
    const fresh = messages.filter(
      (message) =>
        created(message) > since && (startsTurn(message) || message.type === "assistant"),
    );
    const newest = Math.max(since, ...fresh.map(created));
    const prompt = memoryPrompt(fresh);
    if (prompt === undefined) {
      if (newest > since) checkpoints.set(sessionID, newest);
      return 0;
    }
    const people = new Set(
      fresh
        .map((message) => (startsTurn(message) ? authorFromMetadata(message.metadata) : undefined))
        .filter((author): author is string => author !== undefined),
    );
    const reply = await ctx.session.generate({ sessionID, prompt });
    let saved = 0;
    for (const candidate of parseCandidates(reply.text, people)) if (await save(candidate)) saved++;
    checkpoints.set(sessionID, newest);
    return saved;
  }

  function check(sessionID: string): Promise<number> {
    const current = running.get(sessionID);
    if (current) return current;
    const started = run(sessionID).finally(() => running.delete(sessionID));
    running.set(sessionID, started);
    return started;
  }

  const checkLater = (sessionID: string) => {
    check(sessionID).catch((error: unknown) =>
      log(`trustme memory: the automatic check failed: ${String(error)}`),
    );
  };

  const registration = await ctx.session.hook("experimental.idle", async (input) => {
    const sessionID = input.sessionID;
    clearTimeout(timers.get(sessionID));
    timers.delete(sessionID);
    if (!(await ownChat(sessionID))) return;
    const since = checkpoints.get(sessionID);
    const messages: readonly ChatMessage[] = await ctx.session.context({ sessionID });
    const waiting = messages.filter((message) => created(message) > since).length;
    if (waiting >= BURST_MESSAGES) return checkLater(sessionID);
    timers.set(
      sessionID,
      setTimeout(() => {
        timers.delete(sessionID);
        checkLater(sessionID);
      }, quietMs),
    );
  });

  return {
    check,
    async dispose() {
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
      await registration.dispose();
    },
  };
}
