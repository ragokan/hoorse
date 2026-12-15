// A picked project image: the same system picker the composer's attachments use, downscaled natively to 128 px,
// centre-cropped by a square SVG wrapper (so the stored icon is 128 × 128 and nothing large goes over the relay),
// then written to OpenCode's `project.icon.override` on every same-named host. Only raster inputs are accepted:
// SVG/XML and other non-raster files are refused before they can be wrapped or stored.
import { Picker } from "nsh";
import { errorMessage, type Core } from "../../core";
import { setProjectImage } from "../../core/ext";
import { toast } from "../../ui";
import { reportProjectWrite } from "./outcome";

/** The icon's edge, and the source image size limit: aim 32 KB, accept up to 64 KB. */
export const PROJECT_ICON_EDGE = 128;
export const PROJECT_ICON_MAX_BYTES = 64 * 1024;

/** The composer's attachment picker, with the project icon's square-downscale options. */
export const PROJECT_ICON_PICK = { multiple: false, maxDimension: PROJECT_ICON_EDGE, quality: 0.8, format: "compatible" } as const;

/** Only raster formats the picker yields (HEIC is converted to JPEG by the picker's compatible mode). */
const RASTER_MIME_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);

const MIME_BY_EXTENSION: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
};

function tooLarge(bytes: number): Error {
  return new Error(`That image is ${Math.ceil(bytes / 1024)} KB after resizing; the limit is 64 KB.`);
}

/** The picked file's raster image type, from its own type or, when that is generic, its extension; else null. */
export function projectIconMime(file: { name: string; type?: string }): string | null {
  const type = file.type?.toLowerCase();
  if (type) {
    if (RASTER_MIME_TYPES.has(type)) return type;
    if (type.startsWith("image/")) return null;
  }
  const extension = /\.([a-z0-9]+)$/i.exec(file.name)?.[1]?.toLowerCase();
  return extension ? (MIME_BY_EXTENSION[extension] ?? null) : null;
}

/**
 * A square 128 px icon around `sourceUri`: the image covers the viewBox and is centre-cropped by
 * `preserveAspectRatio="xMidYMid slice"`; the outer data URI is URL-encoded (about 1.42× the source bytes), so
 * the 64 KB limit is measured on the decoded source bytes. An animated source shows its first frame in the static
 * SVG image.
 */
export function projectIconSvgDataUri(sourceUri: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${PROJECT_ICON_EDGE} ${PROJECT_ICON_EDGE}" width="${PROJECT_ICON_EDGE}" height="${PROJECT_ICON_EDGE}"><image x="0" y="0" width="${PROJECT_ICON_EDGE}" height="${PROJECT_ICON_EDGE}" preserveAspectRatio="xMidYMid slice" href="${sourceUri}"/></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

/** Whether the bytes start like the raster image type says: a cheap check that a picked file is a readable image. */
export function projectIconSignatureMatches(mime: string, bytes: Uint8Array): boolean {
  if (!RASTER_MIME_TYPES.has(mime)) return false;
  const starts = (signature: number[]) => signature.every((value, index) => bytes[index] === value);
  const ascii = (text: string, offset = 0) => [...text].every((character, index) => bytes[offset + index] === character.charCodeAt(0));
  if (mime === "image/png") return starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (mime === "image/jpeg") return starts([0xff, 0xd8, 0xff]);
  if (mime === "image/webp") return ascii("RIFF") && ascii("WEBP", 8);
  return false;
}

/** Picks one image and returns its `icon.override` data URI, or null when the user cancels. Throws a clear error. */
export async function pickProjectIcon(): Promise<string | null> {
  const [picked] = await Picker.pickImages(PROJECT_ICON_PICK);
  if (!picked) return null;
  const file = picked.file;
  const mime = projectIconMime(file);
  if (!mime) throw new Error("Pick a PNG, JPEG or WebP image.");
  if (!file.size) throw new Error("That image is empty.");
  if (file.size > PROJECT_ICON_MAX_BYTES) throw tooLarge(file.size);
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.length > PROJECT_ICON_MAX_BYTES) throw tooLarge(bytes.length);
  if (!projectIconSignatureMatches(mime, bytes)) throw new Error("That image could not be read.");
  const source = `data:${mime};base64,${Buffer.from(bytes).toString("base64")}`;
  return projectIconSvgDataUri(source);
}

/** Picks an image and writes it to the project of that name on every connected host; returns the override or null. */
export async function applyPickedProjectImage(core: Pick<Core, "hosts">, name: string): Promise<string | null> {
  try {
    const override = await pickProjectIcon();
    if (!override) return null;
    const result = await setProjectImage(core, name, override);
    return reportProjectWrite(result, "image") ? override : null;
  } catch (error) {
    toast.error(errorMessage(error));
    return null;
  }
}
