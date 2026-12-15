import { pngHasTransparency } from "./png-alpha";

/** Claude resizes anything larger itself; sending more costs bytes and no detail. */
export const MAX_EDGE = 1568;
const JPEG_QUALITY = 80;
/**
 * Images with more pixels than this (about 5000 x 4800) are sent as they are: decoding one holds
 * hundreds of MB, and a request can carry anything a client wrote.
 */
export const MAX_PIXELS = 24_000_000;
const CACHE_CHARACTERS = 128 * 1024 * 1024;
const RESIZABLE = new Set(["image/png", "image/jpeg", "image/webp"]);

export interface InlineImage {
  readonly mime: string;
  readonly base64: string;
}

interface Encoder {
  resize(width: number, height?: number): Encoder;
  jpeg(options: { quality: number }): Encoder;
  png(): Encoder;
  webp(options?: { quality: number }): Encoder;
  metadata(): Promise<{ width: number; height: number }>;
  bytes(): Promise<Uint8Array>;
}
type EncoderClass = new (bytes: Uint8Array) => Encoder;

// Every Location evaluates its own copy of this module; one cache serves the process.
const key = Symbol.for("opencode-improved.media.downscale.v1");
interface Entry {
  readonly image: InlineImage | null;
  readonly size: number;
}
const globals = globalThis as typeof globalThis & {
  [key]?: { entries: Map<string, Entry>; characters: number };
};

function cache() {
  return (globals[key] ??= { entries: new Map(), characters: 0 });
}

function remember(id: string, image: InlineImage | null) {
  const state = cache();
  // The key and entry cost a little; a kept result costs its characters.
  const size = 128 + (image?.base64.length ?? 0);
  state.entries.set(id, { image, size });
  state.characters += size;
  for (const [oldest, entry] of state.entries) {
    if (state.characters <= CACHE_CHARACTERS) break;
    state.entries.delete(oldest);
    state.characters -= entry.size;
  }
}

function encoder(): EncoderClass | undefined {
  const image = (Bun as unknown as { Image?: unknown }).Image;
  return typeof image === "function" ? (image as EncoderClass) : undefined;
}

async function shrink(image: InlineImage): Promise<InlineImage | null> {
  const Image = encoder();
  if (!Image) return null;
  const bytes = Buffer.from(image.base64, "base64");
  const { width, height } = await new Image(bytes).metadata();
  if (width * height > MAX_PIXELS) return null;
  const scale = Math.min(1, MAX_EDGE / Math.max(width, height));
  const opaque = image.mime !== "image/png" || !pngHasTransparency(bytes);
  // Both edges, each rounded: the width alone can round up and leave a tall image at 1569.
  const fit = (edge: number) => Math.max(1, Math.min(MAX_EDGE, Math.round(edge * scale)));
  const source = () =>
    scale < 1 ? new Image(bytes).resize(fit(width), fit(height)) : new Image(bytes);
  const candidates: InlineImage[] = [];
  // A JPEG is re-encoded only when it is resized, so running this twice changes nothing.
  if (opaque && (image.mime === "image/png" || (scale < 1 && image.mime === "image/jpeg")))
    candidates.push({
      mime: "image/jpeg",
      base64: Buffer.from(await source().jpeg({ quality: JPEG_QUALITY }).bytes()).toString(
        "base64",
      ),
    });
  if (scale < 1 && image.mime === "image/png")
    candidates.push({
      mime: "image/png",
      base64: Buffer.from(await source().png().bytes()).toString("base64"),
    });
  if (scale < 1 && image.mime === "image/webp")
    candidates.push({
      mime: "image/webp",
      base64: Buffer.from(await source().webp({ quality: JPEG_QUALITY }).bytes()).toString(
        "base64",
      ),
    });
  const best = candidates.reduce<InlineImage | undefined>(
    (smallest, next) =>
      !smallest || next.base64.length < smallest.base64.length ? next : smallest,
    undefined,
  );
  // Without a resize, only a smaller encoding is worth a change.
  if (!best || (scale === 1 && best.base64.length >= image.base64.length)) return null;
  return best;
}

/**
 * The image as the model should get it: at most MAX_EDGE on the long edge, and a PNG without
 * transparency as JPEG when that is smaller. Unchanged when it is already small, of another type,
 * cannot be decoded, or Bun has no image codec. The same input always gives the same output.
 */
export async function downscale(image: InlineImage): Promise<InlineImage> {
  if (!RESIZABLE.has(image.mime)) return image;
  const id = new Bun.CryptoHasher("sha256")
    .update(image.mime)
    .update("\0")
    .update(image.base64)
    .digest("hex");
  const entries = cache().entries;
  const known = entries.get(id);
  if (known) {
    // Refresh recency.
    entries.delete(id);
    entries.set(id, known);
    return known.image ?? image;
  }
  const result = await shrink(image).catch(() => null);
  remember(id, result);
  return result ?? image;
}
