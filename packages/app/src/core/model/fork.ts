// Forking a session.
import type { Page } from "../api";
import { ApiError } from "../api";
import type { AssistantTool, MessageInfo, SessionInfo } from "../types";
import { preparePromptFile, type PreparedPromptFile } from "./prompt-files";
import { recoverMessageContent, type ReadMessageIndex } from "./message-index";
import { APP_NAME } from "../native/app-channel";
import { sessionOrigin } from "./rows";

/** The fork menu's refusal when the reply is not in the loaded messages. */
export const FORK_REPLY_UNAVAILABLE = "That reply is no longer available. Refresh the session before forking.";

/**
 * Native `before` is exclusive. Its successor can be a hidden idle or synthetic message.
 * A reply's closing idle belongs to its turn: excluding it leaves the fork's last execution open.
 * `ids` are the session's loaded message ids, oldest first, without queued prompts; `type` reads
 * a message's type. Undefined forks the whole session.
 */
export function forkBefore(
  ids: readonly string[],
  through: string,
  type: (id: string) => string | undefined,
): string | undefined {
  const index = ids.indexOf(through);
  if (index < 0) throw new Error(FORK_REPLY_UNAVAILABLE);
  const next = ids[index + 1];
  return next !== undefined && type(next) === "idle" ? ids[index + 2] : next;
}

/** A message the host replaced because it was too large to send. */
export function isMessagePlaceholder(message: MessageInfo | undefined): boolean {
  return message?.metadata?.hoorseMessageTooLarge === true;
}

// ---- message pages ----

/** The most messages a page read asks for. Upstream's own full-history reads use the same. */
export const MAX_MESSAGE_PAGE = 200;

export interface MessagePageRequest {
  sessionID: string;
  limit?: number;
  order?: "asc" | "desc";
  cursor?: string;
  /** Only messages of this type (`assistant` for the task scan). */
  type?: string;
}

export type ReadMessagePage = (request: MessagePageRequest, signal?: AbortSignal) => Promise<Page<MessageInfo>>;

/**
 * The tunnel refused a reply as too large (`OpenCodeCallError` code `too_large` in the app): an
 * `ApiError` with that code, or a transport error that carries it (a raw `transport.call`).
 */
export function isTooLargeError(error: unknown): boolean {
  if (error instanceof ApiError) return error.code === "too_large";
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "too_large";
}

/**
 * The app's `createMessagePageReader`: a read asks for its own `limit` (50 when it names none) up
 * to the session's budget in `limits`, which starts at 200 and halves each time the host answers
 * that a page was too large. A page still too large at one message comes from `index`
 * (`sessions.message_index`): its entry, with the content read back in chunks or a placeholder
 * ("Message too large to show here"). Without `index` it rethrows.
 */
export function createMessagePageReader(
  read: ReadMessagePage,
  limits = new Map<string, number>(),
  index?: ReadMessageIndex,
): ReadMessagePage {
  return async (request, signal) => {
    let limit = Math.min(request.limit ?? 50, limits.get(request.sessionID) ?? MAX_MESSAGE_PAGE);
    for (;;) {
      signal?.throwIfAborted();
      try {
        return await read({ ...request, limit }, signal);
      } catch (error) {
        if (!isTooLargeError(error)) throw error;
        if (limit === 1) {
          if (!index) throw error;
          const { limit: _limit, ...scope } = request;
          const result = await index(scope, signal);
          signal?.throwIfAborted();
          const data: MessageInfo[] = [];
          for (const entry of result.data) data.push(await recoverMessageContent(entry, scope, index, signal));
          const cursor: Page<MessageInfo>["cursor"] = {};
          if (result.cursor.next) cursor.next = result.cursor.next;
          if (result.cursor.previous) cursor.previous = result.cursor.previous;
          return { data, cursor };
        }
        limit = Math.max(1, Math.floor(limit / 2));
        limits.set(request.sessionID, limit);
      }
    }
  };
}

// ---- transcript fork ----

/**
 * Uses a 100,000-character context budget, with a stricter UTF-8 byte bound so the
 * native file always stays inline and can travel to another host without an upload.
 */
export const MAX_TRANSCRIPT_BYTES = 100_000;
const OMITTED = "[Earlier chat history omitted]\n";
const encoder = new TextEncoder();
const size = (text: string) => encoder.encode(text).length;

export class ForkTranscriptError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ForkTranscriptError";
  }
}

/** How a transcript names a tool call: the app's `buildToolCallDisplayModel` fields it reads. */
export interface TranscriptToolDisplay {
  displayName: string;
  summary?: string | null;
  errorText?: string | null;
}

/**
 * Describes one tool call for the transcript. The app builds it with
 * `buildToolCallDisplayModel({ name, status, error, detail: openCodeToolDetail(tool, undefined),
 * metadata, cwd })`, where `status` is the tool's state with "error" read as "failed" and
 * "streaming" as "running". Core has no display model; without a describer a call reads
 * `[<tool name>] <state>`.
 */
export type TranscriptToolDescriber = (tool: AssistantTool, cwd: string) => TranscriptToolDisplay;

const plainTool: TranscriptToolDescriber = (tool) => ({ displayName: tool.name });

const concise = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, 200);

function toolEntry(tool: AssistantTool, cwd: string, describe: TranscriptToolDescriber): string {
  const display = describe(tool, cwd);
  const summary = display.summary ? concise(display.summary) : tool.state.status;
  const error = display.errorText ? `\n[Error] ${concise(display.errorText)}` : "";
  return `[${display.displayName}] ${summary}${error}`;
}

/** One message's transcript lines, in their native order. */
export function transcriptEntries(message: MessageInfo, cwd: string, describe: TranscriptToolDescriber = plainTool): string[] {
  if (isMessagePlaceholder(message)) return ["[Message too large to include]"];
  if (message.type === "compaction") return ["[Compacted]"];
  if (message.type === "shell") return [`[Shell] ${concise(message.command)}`];
  if (message.type === "skill") return [`[Skill] ${concise(message.name)}`];
  if (message.type === "user") {
    const text = message.text.trim();
    const files = (message.files ?? []).map((file) => `[Attachment: ${file.name || "File"}]`);
    // Another chat's message is a user message OpenCode took from an agent: the fork must not read it as the user's words.
    const author = sessionOrigin(message.metadata) ? "Another chat" : "User";
    return [text ? `[${author}] ${text}` : "", ...files].filter(Boolean);
  }
  if (message.type !== "assistant") return [];
  return message.content.flatMap((part) => {
    if (part.type === "tool") return [toolEntry(part, cwd, describe)];
    if (part.type !== "text" || !part.text.trim()) return [];
    return [`[Assistant] ${part.text.trim()}`];
  });
}

function fitEntry(text: string, budget: number): string {
  const marker = "\n[Message truncated]\n";
  let low = 0;
  let high = text.length;
  while (low < high) {
    const count = Math.ceil((low + high) / 2);
    const head = Math.ceil(count / 2);
    const tail = Math.floor(count / 2);
    const candidate = text.slice(0, head) + marker + (tail ? text.slice(-tail) : "");
    if (size(candidate) <= budget) low = count;
    else high = count - 1;
  }
  const head = Math.ceil(low / 2);
  const tail = Math.floor(low / 2);
  return text.slice(0, head) + marker + (tail ? text.slice(-tail) : "");
}

export interface ForkTranscriptInput {
  session: SessionInfo;
  hostLabel: string;
  /** The reply the transcript ends with. */
  through: string;
  capturedAt: Date;
  signal?: AbortSignal;
  /** Whether the open chat has `through` loaded (the app checks its store before reading). */
  hasMessage: (id: string) => boolean;
  /** Raw page reads (`message.list`); the transcript pages newest first with its own budget. */
  read: ReadMessagePage;
  /** `sessions.message_index`, for a page too large at one message (`OpenCodeApi.messageIndex`). */
  index?: ReadMessageIndex;
  /** The open chat's learned page budget, if any (the app's `messagePageLimit`); never changed. */
  pageLimit?: number;
  describeTool?: TranscriptToolDescriber;
}

/**
 * The transcript fork's text: the conversation through
 * `through`, newest kept first within 100,000 UTF-8 bytes, wrapped in `<chat-history-summary>`.
 * Reads native history independently of the visible window; never changes its paging state.
 */
export async function buildForkTranscript(input: ForkTranscriptInput): Promise<string> {
  const { session, signal } = input;
  const unavailable = FORK_REPLY_UNAVAILABLE;
  signal?.throwIfAborted();
  if (!input.hasMessage(input.through)) throw new ForkTranscriptError(unavailable);
  const metadata = (text: string) => text.trim().slice(0, 1000);
  const header = [
    "<chat-history-summary>",
    `Chat history from a previous ${APP_NAME} session.`,
    `Source session: ${metadata(session.title ?? "Untitled")} (${session.id})`,
    `Source host: ${metadata(input.hostLabel)}`,
    `Source directory: ${metadata(session.location.directory)}`,
    `Captured at: ${input.capturedAt.toISOString()}`,
    "",
    "",
  ].join("\n");
  const footer = "\n</chat-history-summary>";
  const budget = MAX_TRANSCRIPT_BYTES - size(header + footer + OMITTED);
  const entries: string[] = [];
  let bytes = 0;
  let truncated = false;
  let found = false;
  function collect(entry: string) {
    if (bytes + size(entry) + 1 > budget) {
      if (!entries.length) entries.push(fitEntry(entry, budget - 1));
      truncated = true;
      return false;
    }
    entries.push(entry);
    bytes += size(entry) + 1;
    return true;
  }
  // A file-heavy message can shrink the budget to one. This export recovers its own budget after
  // passing it without changing the open chat's learned limit.
  const limits = new Map([[session.id, input.pageLimit ?? MAX_MESSAGE_PAGE]]);
  const readPage = createMessagePageReader(input.read, limits, input.index);
  let cursor: string | undefined;
  history: do {
    signal?.throwIfAborted();
    const page = await readPage(
      { sessionID: session.id, limit: MAX_MESSAGE_PAGE, ...(cursor ? { cursor } : { order: "desc" as const }) },
      signal,
    );
    signal?.throwIfAborted();
    limits.set(session.id, Math.min(MAX_MESSAGE_PAGE, (limits.get(session.id) ?? MAX_MESSAGE_PAGE) * 2));
    for (const message of page.data) {
      if (message.id === input.through) found = true;
      if (!found) continue;
      // Pages run newest first, but parts within a message keep their native order.
      for (const entry of transcriptEntries(message, session.location.directory, input.describeTool).reverse())
        if (!collect(entry)) break history;
    }
    const next = page.cursor?.next ?? undefined;
    if (next && next === cursor) throw new ForkTranscriptError("Could not read the conversation. Try again.");
    cursor = next;
  } while (cursor);
  if (!found) throw new ForkTranscriptError(unavailable);
  if (!entries.length) throw new ForkTranscriptError("There is no conversation to attach.");
  return header + (truncated ? OMITTED : "") + entries.reverse().join("\n") + footer;
}

/**
 * The transcript as the new session's attachment: "Chat history.txt", inline, with the source
 * session's title under the pill. It never uploads ("Chat history must be portable."). The draft
 * and the new-session route stay with the app.
 */
export function transcriptPromptFile(text: string, sessionTitle?: string): Promise<PreparedPromptFile> {
  const bytes = encoder.encode(text);
  return preparePromptFile(
    {
      fileName: "Chat history.txt",
      mimeType: "text/plain",
      ...(sessionTitle !== undefined ? { subtitle: sessionTitle } : {}),
      byteSize: bytes.length,
      readBytes: async () => bytes,
    },
    async () => {
      throw new ForkTranscriptError("Chat history must be portable.");
    },
  );
}