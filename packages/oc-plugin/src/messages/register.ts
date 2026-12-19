import type { MessageListInput, SessionMessageInfo } from "@opencode/client";
import { ownService } from "../runtime/own-service";
import { isRecord } from "../shared/record";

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

// Recovery keeps the exact one-message native window and never writes native history.
export function createMessageIndexRpc() {
  const types = [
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
  ] as const;
  type Scope = Omit<MessageListInput, "limit"> & {
    content?: { id: string; sha256: string; offset: number };
  };
  function isScope(input: unknown): input is Scope {
    if (!isRecord(input) || typeof input.sessionID !== "string") return false;
    const { cursor, order, type, content } = input;
    return (
      (cursor === undefined || typeof cursor === "string") &&
      (order === undefined || order === "asc" || order === "desc") &&
      (type === undefined || types.some((name) => name === type)) &&
      (content === undefined ||
        (isRecord(content) &&
          typeof content.id === "string" &&
          typeof content.sha256 === "string" &&
          typeof content.offset === "number"))
    );
  }
  return {
    methods: {
      "sessions.message_index": {
        input: {
          type: "object",
          additionalProperties: false,
          required: ["sessionID"],
          properties: {
            sessionID: { type: "string", minLength: 1, maxLength: 256 },
            cursor: { type: "string", maxLength: 8192 },
            order: { enum: ["asc", "desc"] },
            type: { enum: types },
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
        },
        output: {
          type: "object",
          additionalProperties: false,
          required: ["data", "cursor"],
          properties: {
            data: {
              type: "array",
              maxItems: 1,
              items: {
                type: "object",
                additionalProperties: false,
                required: ["id", "type", "time", "byteSize"],
                properties: {
                  id: { type: "string", maxLength: 256 },
                  type: { enum: types },
                  byteSize: { type: "integer", minimum: 0 },
                  sha256: { type: "string", minLength: 64, maxLength: 64 },
                  outcome: { enum: ["succeeded", "failed", "interrupted"] },
                  time: {
                    type: "object",
                    additionalProperties: false,
                    required: ["created"],
                    properties: { created: { type: "number" } },
                  },
                },
              },
            },
            content: {
              anyOf: [
                {
                  type: "object",
                  additionalProperties: false,
                  required: ["state"],
                  properties: { state: { enum: ["changed", "too_large"] } },
                },
                {
                  type: "object",
                  additionalProperties: false,
                  required: ["state", "id", "sha256", "byteSize", "offset", "data", "nextOffset"],
                  properties: {
                    state: { const: "ready" },
                    id: { type: "string", maxLength: 256 },
                    sha256: { type: "string", minLength: 64, maxLength: 64 },
                    byteSize: { type: "integer", minimum: 1, maximum: CONTENT_LIMIT },
                    offset: { type: "integer", minimum: 0, maximum: CONTENT_LIMIT - 1 },
                    data: { type: "string", maxLength: Math.ceil(CHUNK_LIMIT / 3) * 4 },
                    nextOffset: {
                      anyOf: [
                        { type: "integer", minimum: 1, maximum: CONTENT_LIMIT },
                        { type: "null" },
                      ],
                    },
                  },
                },
              ],
            },
            cursor: {
              type: "object",
              additionalProperties: false,
              properties: {
                next: { anyOf: [{ type: "string", maxLength: 8192 }, { type: "null" }] },
                previous: { anyOf: [{ type: "string", maxLength: 8192 }, { type: "null" }] },
              },
            },
          },
        },
      },
    },
    handlers: {
      async "sessions.message_index"(scope: unknown, context: { signal: AbortSignal }) {
        if (!isScope(scope)) throw new TypeError("Invalid sessions.message_index input");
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
    },
  } as const;
}
