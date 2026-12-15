// A Markdown preview's relative images (components/markdown/images.ts, image-source.ts): which image sources
// name a file, which the preview reads from the host and draws itself (Markdown's `renderImage`), and their type.

import { isAbsolutePath } from "./paths";

const SCHEME = /^([a-z][a-z0-9+.-]*):/i;

/** The image types NSH's `Image` shows from bytes. */
const IMAGE_TYPES: Readonly<Record<string, string>> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
};

/** The type of an image file by its extension, or null for a file that is not one. */
export function imageMimeType(path: string): string | null {
  const name = path.split(/[\\/]/).pop() ?? "";
  const dot = name.lastIndexOf(".");
  return dot < 0 ? null : (IMAGE_TYPES[name.slice(dot + 1).toLowerCase()] ?? null);
}

/** Whether an image source names a file (a path, or `file:`) rather than a web address or inline data. */
export function isLocalImageSource(source: string): boolean {
  const trimmed = source.trim();
  if (!trimmed || trimmed.startsWith("//") || trimmed.startsWith("#")) return false;
  if (isAbsolutePath(trimmed)) return true;
  const scheme = SCHEME.exec(trimmed)?.[1]?.toLowerCase();
  return !scheme || scheme === "file";
}
