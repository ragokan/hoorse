import type { MessageListInput, MessageListOutput, SessionMessageInfo } from "@opencode/client";
import type { RpcContribution } from "../index";
import { ownService } from "../runtime/own-service";
import { answer, area, input } from "../runtime/rpc";

const CONTENT_LIMIT = 32 * 1024 * 1024;
const CHUNK_LIMIT = 2 * 1024 * 1024;
const TEXT_LIMIT = 8 * 1024 * 1024;

function recoverable(message: SessionMessageInfo, serialized: string): boolean {
  const bytes = Buffer.byteLength(serialized, "utf8");
  if (bytes > CONTENT_LIMIT) return false;
  if (bytes <= TEXT_LIMIT) return true;
  // Exempt only native file payloads, retaining the renderer's existing text-size guard.
  let remaining = bytes;
  const payloadSize = (value: string) => Buffer.byteLength(JSON.stringify(value), "utf8") - 2;
  if (message.type === "user") {
    for (const file of message.files ?? []) remaining -= payloadSize(file.data);
  } else if (message.type === "assistant") {
    for (const part of message.content) {
      if (part.type !== "tool" || !("content" in part.state)) continue;
      for (const item of part.state.content ?? []) {
        if (item.type !== "file") continue;
        const prefix = /^data:[^,]*;base64,/.exec(item.uri)?.[0];
        if (prefix) remaining -= payloadSize(item.uri) - payloadSize(prefix);
      }
    }
  }
  return remaining <= TEXT_LIMIT;
}

function indexMessage(message: SessionMessageInfo) {
  const serialized = JSON.stringify(message);
  const sha256 = recoverable(message, serialized)
    ? new Bun.CryptoHasher("sha256").update(serialized, "utf8").digest("hex")
    : undefined;
  return {
    serialized,
    entry: {
      id: message.id,
      type: message.type,
      time: { created: message.time.created },
      byteSize: Buffer.byteLength(serialized, "utf8"),
      ...(sha256 ? { sha256 } : {}),
      ...(message.type === "idle" ? { outcome: message.outcome } : {}),
    },
  };
}

type Entry = ReturnType<typeof indexMessage>["entry"];
type Scope = Omit<MessageListInput, "limit"> & {
  content?: { id: string; sha256: string; offset: number };
};
interface Answer {
  data: Entry[];
  cursor: MessageListOutput["cursor"];
  content?:
    | { state: "changed" | "too_large" }
    | {
        state: "ready";
        id: string;
        sha256: string;
        byteSize: number;
        offset: number;
        /** Base64 of the message's JSON from `offset`, at most CHUNK_LIMIT bytes of it. */
        data: string;
        nextOffset: number | null;
      };
}

const methods = {
  "sessions.message_index": {
    input: input<Scope>({
      type: "object",
      additionalProperties: false,
      required: ["sessionID"],
      properties: {
        sessionID: { type: "string", minLength: 1, maxLength: 256 },
        cursor: { type: "string", maxLength: 8192 },
        order: { enum: ["asc", "desc"] },
        type: {
          enum: [
            "agent-switched",
            "model-switched",
            "location-switched",
            "user",
            "synthetic",
            "system",
            "skill",
            "shell",
            "assistant",
            "compaction",
            "idle",
          ],
        },
        content: {
          type: "object",
          additionalProperties: false,
          required: ["id", "sha256", "offset"],
          properties: {
            id: { type: "string", minLength: 1, maxLength: 256 },
            sha256: { type: "string", minLength: 64, maxLength: 64 },
            offset: { type: "integer", minimum: 0, maximum: CONTENT_LIMIT - 1 },
          },
        },
      },
    }),
    output: answer<Answer>(),
  },
} as const;

// Recovery keeps the exact one-message native window and never writes native history.
export function createMessageIndexRpc(): RpcContribution {
  return area(methods, {
    async "sessions.message_index"(scope, context): Promise<Answer> {
      const { sessionID, cursor, order = "desc", type } = scope;
      const page = await (
        await ownService()
      ).session.message.list(
        { sessionID, limit: 1, ...(cursor ? { cursor } : { order }), ...(type ? { type } : {}) },
        {
          signal: context.signal,
          ...(scope.content ? { maxResponseBytes: CONTENT_LIMIT + 128 * 1024 } : {}),
        },
      );
      const indexed = page.data[0] ? indexMessage(page.data[0]) : undefined;
      const data = indexed ? [indexed.entry] : [];
      if (!scope.content) return { data, cursor: page.cursor };
      const requested = scope.content;
      const entry = indexed?.entry;
      if (
        !entry ||
        entry.id !== requested.id ||
        (entry.sha256 && entry.sha256 !== requested.sha256)
      )
        return { data, cursor: page.cursor, content: { state: "changed" } };
      if (!entry.sha256 || !indexed)
        return { data, cursor: page.cursor, content: { state: "too_large" } };
      const bytes = Buffer.from(indexed.serialized, "utf8");
      if (requested.offset >= bytes.length)
        throw new Error("Native message content offset is out of range");
      const end = Math.min(requested.offset + CHUNK_LIMIT, bytes.length);
      return {
        data,
        cursor: page.cursor,
        content: {
          state: "ready",
          id: entry.id,
          sha256: entry.sha256,
          byteSize: bytes.length,
          offset: requested.offset,
          data: bytes.subarray(requested.offset, end).toString("base64"),
          nextOffset: end === bytes.length ? null : end,
        },
      };
    },
  });
}
