// Stored image originals (`media:<hash>`, what a message read gives for stored media) for tiles, thumbnails, the
// lightbox and rewind: read from the host and kept in memory, the least recently used dropped first. Nothing goes
// to disk. The hash is of the bytes, so a kept copy can't go stale.
import { inlineImageByteLength, MAX_OPENCODE_RESPONSE_BYTES } from "@hoorse/protocol/opencode/tool-attachment";
import type { OpenCodeApi } from "./api";
import { isTooLargeError } from "./model/fork";
import type { MessageFile, MessageInfo } from "./types";

/** Base64 characters kept, about as many bytes of memory. */
const KEPT_LIMIT = 24 * 1024 * 1024;

/** The source for a stored original (an image lightbox source without the pending state). */
export type StoredOriginal = { type: "uri"; uri: string } | { type: "too-large" } | { type: "failed" };

export const isStoredMedia = (uri: string) => uri.startsWith("media:");

/** Hash → base64, the least recently used first. */
const kept = new Map<string, string>();
let keptLength = 0;
/** Reads under way, by the connection they are on: two tiles of one image read it once. */
const reading = new WeakMap<OpenCodeApi, Map<string, Promise<string>>>();

function keep(hash: string, data: string): void {
  keptLength += data.length - (kept.get(hash)?.length ?? 0);
  kept.delete(hash);
  kept.set(hash, data);
  for (const [oldest, value] of kept) {
    if (keptLength <= KEPT_LIMIT) break;
    kept.delete(oldest);
    keptLength -= value.length;
  }
}

function recall(hash: string): string | undefined {
  const data = kept.get(hash);
  if (data !== undefined) {
    kept.delete(hash);
    kept.set(hash, data);
  }
  return data;
}

/** A stored original's bytes as base64, from memory or the host; rejects with the host's reason. Failures aren't kept. */
export function readStoredMedia(api: OpenCodeApi, uri: string): Promise<string> {
  const hash = uri.slice("media:".length);
  const held = recall(hash);
  if (held !== undefined) return Promise.resolve(held);
  const reads = reading.get(api) ?? new Map<string, Promise<string>>();
  reading.set(api, reads);
  let read = reads.get(hash);
  if (!read) {
    read = api
      .storedMedia(hash)
      .then((reply) => {
        keep(hash, reply.data);
        return reply.data;
      })
      .finally(() => reads.delete(hash));
    reads.set(hash, read);
  }
  return read;
}

function original(data: string, mime: string): StoredOriginal {
  const uri = `data:${mime};base64,${data}`;
  return inlineImageByteLength(uri) <= MAX_OPENCODE_RESPONSE_BYTES ? { type: "uri", uri } : { type: "too-large" };
}

/** A `media:<hash>` original already in memory, as a data URI of `mime`. */
export function keptOriginal(uri: string, mime: string): StoredOriginal | undefined {
  const data = recall(uri.slice("media:".length));
  return data === undefined ? undefined : original(data, mime);
}

/** Reads a `media:<hash>` original as a data URI of `mime`; never throws. */
export async function loadStoredOriginal(api: OpenCodeApi, uri: string, mime: string): Promise<StoredOriginal> {
  try {
    return original(await readStoredMedia(api, uri), mime);
  } catch (error) {
    return { type: isTooLargeError(error) ? "too-large" : "failed" };
  }
}

/**
 * Live events carry images as bytes, and reading the same message again names them by `media:<hash>`. The bytes the
 * chat already `held` are kept under that name, so nothing on screen loads twice.
 */
export function keepMediaBytes(held: readonly MessageInfo[], read: readonly MessageInfo[]): void {
  const before = new Map(held.map((message) => [message.id, message]));
  const name = (uri: string | undefined, data: string | undefined) => {
    if (uri && data && isStoredMedia(uri)) keep(uri.slice("media:".length), data);
  };
  for (const message of read) {
    const old = before.get(message.id);
    if (message.type === "user" && old?.type === "user") {
      // A sent prompt's files never change, so they match by place.
      message.files?.forEach((file, index) => name((file as MessageFile).uri, (old.files?.[index] as MessageFile | undefined)?.data));
    } else if (message.type === "assistant" && old?.type === "assistant") {
      for (const part of message.content) {
        if (part.type !== "tool" || part.state.status !== "completed") continue;
        const previous = old.content.find((item) => item.type === "tool" && item.id === part.id);
        // Only a finished call's content is final, so its places match.
        if (previous?.type !== "tool" || previous.state.status !== "completed") continue;
        const { content } = previous.state;
        part.state.content?.forEach((item, index) => {
          const was = content?.[index];
          if (item.type === "file" && was?.type === "file" && was.uri.startsWith("data:")) name(item.uri, was.uri.slice(was.uri.indexOf(",") + 1));
        });
      }
    }
  }
}
