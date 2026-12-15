/**
 * The image budget for what models are sent. Stored parts and blobs keep every image; only the
 * request forgets older ones. Sizes are base64 characters, as requests carry them.
 */

/** Older images are trimmed only once the images in a request pass this. */
export const TRIM_ABOVE = 8 * 1024 * 1024;
/** A trim cuts the kept images back to this. */
export const TRIM_TO = 4 * 1024 * 1024;
/** Anthropic refuses a request with more than 100 images; older ones are cut past this many. */
export const MAX_IMAGES = 90;
/** A cut for the count keeps this many, so the cut moves once per 30 new images and not each. */
export const COUNT_TO = 60;
/** Images a request keeps when it was already refused as too large. */
export const HARD_KEEP = 2;

interface ImageSlot {
  /** Base64 characters. */
  readonly bytes: number;
  /** In the newest user message or the prompt that started the turn. */
  readonly protected: boolean;
}

/**
 * Positions (oldest first) of the images to replace with a note.
 *
 * The cut is replayed over the whole image sequence: walking the images in order, once those since
 * the cut pass TRIM_ABOVE bytes or MAX_IMAGES images the cut moves forward until they are back
 * within TRIM_TO and COUNT_TO. A request that only appends to the last one reaches the same cut
 * for every image they share, so the cut, and with it the prompt-cache prefix, moves only when the
 * kept images pass a limit again; no state is kept between requests. Protected images stay in the
 * request even behind the cut, and go with the rest once a newer message replaces them. `hard`
 * keeps only the newest HARD_KEEP images, and the protected ones.
 */
export function imageCut(slots: readonly ImageSlot[], hard = false): ReadonlySet<number> {
  const removed = new Set<number>();
  if (hard) {
    for (let i = 0; i < slots.length - HARD_KEEP; i++) if (!slots[i]!.protected) removed.add(i);
    return removed;
  }
  let cut = 0;
  let kept = 0;
  for (let i = 0; i < slots.length; i++) {
    kept += slots[i]!.bytes;
    if (kept <= TRIM_ABOVE && i - cut + 1 <= MAX_IMAGES) continue;
    while (cut <= i && (kept > TRIM_TO || i - cut + 1 > COUNT_TO)) kept -= slots[cut++]!.bytes;
  }
  for (let i = 0; i < cut; i++) if (!slots[i]!.protected) removed.add(i);
  return removed;
}

/** The text that stands in for a removed tool-result image. */
export function toolImageNote(label: string) {
  return `[screenshot removed to keep the request small: ${label}; take or read it again if you need it]`;
}

/** The text that stands in for a removed image the user attached. */
export function attachedImageNote(label: string) {
  return `[image removed to keep the request small: ${label}; ask the user to attach it again if you need it]`;
}
