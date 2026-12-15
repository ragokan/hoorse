// Stored image originals for tiles and the lightbox: a `media:<hash>` original read from the host, refused as too large by a 413,
// by the tunnel's `too_large`, or when its data URI would exceed the response limit.
import { inlineImageByteLength, MAX_OPENCODE_RESPONSE_BYTES } from "@hoorse/protocol/opencode/tool-attachment";
import type { OpenCodeApi } from "./api";
import { isTooLargeError } from "./model/fork";

/** The source for a stored original (attachment-lightbox.tsx `ImageLightboxSource` without pending). */
export type StoredOriginal = { type: "uri"; uri: string } | { type: "too-large" } | { type: "failed" };

/** Reads a `media:<hash>` original as a data URI of `mime`; never throws. */
export async function loadStoredOriginal(api: OpenCodeApi, uri: string, mime: string, signal?: AbortSignal): Promise<StoredOriginal> {
  try {
    const reply = await api.storedMedia(uri.slice(6), signal);
    const original = `data:${mime};base64,${reply.data}`;
    return inlineImageByteLength(original) <= MAX_OPENCODE_RESPONSE_BYTES ? { type: "uri", uri: original } : { type: "too-large" };
  } catch (error) {
    return { type: isTooLargeError(error) ? "too-large" : "failed" };
  }
}
