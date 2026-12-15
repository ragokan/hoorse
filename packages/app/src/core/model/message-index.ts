// A message page too large for the tunnel even at one message: the plugin's message index
// (`sessions.message_index`) lists it without its content, and the content is read back in chunks.
import type { MessageInfo } from "../types";
import type { MessagePageRequest } from "./fork";

export type MessageIndexInput = Omit<MessagePageRequest, "limit"> & {
  content?: { id: string; sha256: string; offset: number };
};
export const MESSAGE_CONTENT_LIMIT = 32 * 1024 * 1024;
export const MESSAGE_CHUNK_LIMIT = 2 * 1024 * 1024;
export interface MessageIndexEntry {
  id: string;
  type: string;
  time: { created: number };
  byteSize: number;
  /** SHA-256 of the serialized message, lowercase hex. */
  sha256?: string;
  outcome?: "succeeded" | "failed" | "interrupted";
}
export interface MessageIndexOutput {
  /** A page read after the fallback is one message at most. */
  data: MessageIndexEntry[];
  cursor: { next?: string | null; previous?: string | null };
  content?:
    | { state: "changed" | "too_large" }
    | {
        state: "ready";
        id: string;
        sha256: string;
        byteSize: number;
        offset: number;
        data: string;
        nextOffset: number | null;
      };
}
export type ReadMessageIndex = (input: MessageIndexInput, signal?: AbortSignal) => Promise<MessageIndexOutput>;

export const OVERSIZE_MESSAGE_TEXT = "Message too large to show here";

/** A payload-free local placeholder preserves the native paging anchor. */
export function messagePlaceholder(entry: MessageIndexEntry): MessageInfo {
  return {
    type: "user",
    id: entry.id,
    time: entry.time,
    text: OVERSIZE_MESSAGE_TEXT,
    metadata: {
      hoorseMessageTooLarge: true,
      originalType: entry.type,
      ...(entry.outcome ? { originalOutcome: entry.outcome } : {}),
    },
  };
}

/** History changed under a recovery read (recovery.ts). */
export class SnapshotChangedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SnapshotChangedError";
  }
}

const invalid = () => new Error("Invalid native message recovery content");

/**
 * The reply's two page-level rules: at most one entry (a page that fell back to the index is one
 * message) and a cursor object. The entry itself is checked as it is used (readChunk, parseMessage).
 */
export function messageIndexOutput(value: unknown): MessageIndexOutput {
  const reply = value && typeof value === "object" ? (value as Partial<MessageIndexOutput>) : null;
  if (!reply || !Array.isArray(reply.data) || reply.data.length > 1 || !reply.cursor || typeof reply.cursor !== "object")
    throw invalid();
  // The entry's fields the reader uses before any content read (id, type, time, byteSize) are checked
  // here; readChunk and parseMessage check the rest against the entry.
  for (const entry of reply.data) {
    if (
      !entry ||
      typeof entry !== "object" ||
      typeof entry.id !== "string" ||
      typeof entry.type !== "string" ||
      typeof entry.byteSize !== "number" ||
      !entry.time ||
      typeof entry.time.created !== "number"
    )
      throw invalid();
  }
  return reply as MessageIndexOutput;
}

function unchanged(entry: MessageIndexEntry, result: MessageIndexOutput): boolean {
  const current = result.data[0];
  return (
    result.content?.state !== "changed" &&
    current?.id === entry.id &&
    current.sha256 === entry.sha256 &&
    current.byteSize === entry.byteSize
  );
}

/**
 * Strict base64, as message-content.ts reads it (`Buffer.from(…, "base64")`, then re-encoded to
 * compare): the bytes of a canonical encoding, or null. One native decode per chunk.
 */
function decodeBase64(text: string): Uint8Array | null {
  const bytes = Buffer.from(text, "base64");
  // Buffer skips characters that are not base64, so only a canonical encoding of the text passes.
  return bytes.toString("base64") === text ? bytes : null;
}

function readChunk(entry: MessageIndexEntry, content: MessageIndexOutput["content"], offset: number): Uint8Array {
  if (!content || content.state !== "ready") throw invalid();
  if (
    content.id !== entry.id ||
    content.sha256 !== entry.sha256 ||
    content.byteSize !== entry.byteSize ||
    content.offset !== offset ||
    content.data.length > Math.ceil(MESSAGE_CHUNK_LIMIT / 3) * 4
  )
    throw invalid();
  const end = Math.min(offset + MESSAGE_CHUNK_LIMIT, entry.byteSize);
  const bytes = decodeBase64(content.data);
  if (
    !bytes ||
    bytes.length !== end - offset ||
    content.nextOffset !== (end === entry.byteSize ? null : end)
  )
    throw invalid();
  return bytes;
}

function parseMessage(bytes: Uint8Array, entry: MessageIndexEntry): MessageInfo {
  const message: unknown = JSON.parse(new TextDecoder().decode(bytes));
  if (
    !message ||
    typeof message !== "object" ||
    !("id" in message) ||
    message.id !== entry.id ||
    !("type" in message) ||
    message.type !== entry.type ||
    !("time" in message) ||
    !message.time ||
    typeof message.time !== "object" ||
    !("created" in message.time) ||
    message.time.created !== entry.time.created
  )
    throw invalid();
  return message as MessageInfo;
}

/**
 * An indexed message's content, read in 2 MiB chunks and checked against the index entry. A
 * message over 32 MiB, without a hash, or one the host calls too large reads as its placeholder;
 * history that changed meanwhile throws `SnapshotChangedError`.
 */
export async function recoverMessageContent(
  entry: MessageIndexEntry,
  scope: MessageIndexInput,
  index: ReadMessageIndex,
  signal?: AbortSignal,
): Promise<MessageInfo> {
  if (!entry.sha256 || entry.byteSize > MESSAGE_CONTENT_LIMIT) return messagePlaceholder(entry);
  if (!Number.isSafeInteger(entry.byteSize) || entry.byteSize < 1) throw invalid();
  const chunks: Uint8Array[] = [];
  let offset = 0;
  while (offset < entry.byteSize) {
    signal?.throwIfAborted();
    const result = await index({ ...scope, content: { id: entry.id, sha256: entry.sha256, offset } }, signal);
    signal?.throwIfAborted();
    if (!unchanged(entry, result)) throw new SnapshotChangedError("Session history changed while loading. Try again.");
    if (result.content?.state === "too_large") return messagePlaceholder(entry);
    const bytes = readChunk(entry, result.content, offset);
    chunks.push(bytes);
    offset += bytes.length;
  }
  const all = new Uint8Array(entry.byteSize);
  let at = 0;
  for (const chunk of chunks) {
    all.set(chunk, at);
    at += chunk.length;
  }
  return parseMessage(all, entry);
}
