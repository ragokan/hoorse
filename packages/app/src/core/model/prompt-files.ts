// Prompt attachments: when a file is inlined as a `data:` URI and when it is uploaded to the host
// and sent as a `file:` URI, and the size limits. See docs/client-api.md §5.5.
import type { PromptFile } from "../types";
import { convertImageToPng } from "./image-convert";

/**
 * Attachments per prompt. Native admits 20 MiB, but its inline event frames have an 8 MiB ceiling,
 * so the app leaves room for base64 and event metadata.
 */
export const PROMPT_FILES_MAX_BYTES = 4 * 1024 * 1024;
/** Files up to this size, and images of any size, are inlined; larger ones are uploaded. */
export const PROMPT_INLINE_MAX_BYTES = 256 * 1024;
/** Prompt text plus attachments (base64 included) must stay under this. */
export const PROMPT_TOTAL_MAX_BYTES = 7 * 1024 * 1024;

/** A file to attach, before it is read (the app's `SelectedFile`). */
export interface PromptFileSource {
  fileName: string;
  mimeType: string;
  /** Known size, checked before reading. */
  byteSize?: number;
  /** Reads at most `maxBytes`; a larger file may throw `FileReadLimitError`. */
  readBytes(maxBytes: number): Promise<Uint8Array>;
  /** Shown under the pill (a folder file's path and range). */
  subtitle?: string;
  /** The name the prompt sends (defaults to `fileName`). */
  promptName?: string;
}

/** An attachment ready to send (the app's `PromptFile`): `part` goes in the prompt's `files`. */
export interface PreparedPromptFile {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  part: PromptFile;
  /** A `data:` URI for image previews. */
  previewUri?: string;
  subtitle?: string;
  /** The host an uploaded (`file:`) attachment lives on; it cannot go to another host. */
  hostId?: string;
}

/** What a folder file attaches: the whole file or a line range (1-based, inclusive). */
export type FolderFileSelection = { kind: "whole_file" } | { kind: "line_range"; startLine: number; endLine: number };

/** Uploads bytes to the host; resolves with the host path (`HostStore.uploadFile`). */
export type PromptFileUpload = (input: { fileName: string; mimeType: string; bytes: Uint8Array }) => Promise<{ path: string }>;

export class FileReadLimitError extends Error {
  constructor() {
    super("The selected file is too large for the remaining size limit.");
    this.name = "FileReadLimitError";
  }
}

let sequence = 0;
export function attachmentId() {
  return `attachment-${Date.now()}-${++sequence}`;
}

function promptFileSizeError(name: string) {
  return new Error(
    `${name} is too large. Attachments are limited to 4 MiB per prompt. Choose smaller files or add fewer attachments.`,
  );
}

export function assertPromptFileSize(size: number, name: string) {
  if (size > PROMPT_FILES_MAX_BYTES) throw promptFileSizeError(name);
}

async function readPromptFileBytes(file: PromptFileSource, maxBytes: number) {
  try {
    return await file.readBytes(maxBytes);
  } catch (error) {
    if (error instanceof FileReadLimitError) throw promptFileSizeError("This selection");
    throw error;
  }
}

function base64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}

/** A host path as a `file:` URI (POSIX, Windows drive and UNC paths). */
export function fileUri(path: string) {
  const normalized = path.replace(/\\/g, "/");
  const segments = normalized.split("/");
  if (normalized.startsWith("//")) return `file://${segments.slice(2).map(encodeURIComponent).join("/")}`;
  if (/^[a-z]:\//i.test(normalized))
    return `file:///${segments[0]}/${segments.slice(1).map(encodeURIComponent).join("/")}`;
  if (!normalized.startsWith("/")) throw new Error("The upload did not return an absolute host path.");
  return `file://${segments.map(encodeURIComponent).join("/")}`;
}

function hostPath(directory: string, path: string) {
  const absolute = /^(?:[a-z]:[\\/]|[\\/])/i.test(path);
  return absolute ? path : `${directory.replace(/[\\/]$/, "")}/${path}`;
}

/** A host folder as an attachment: OpenCode expands it itself (no bytes are read). */
export function directoryPromptFile(directory: string, path: string): PreparedPromptFile {
  return {
    id: attachmentId(),
    name: path,
    mimeType: "application/x-directory",
    size: 0,
    part: { uri: fileUri(hostPath(directory, path)), name: path },
  };
}

/**
 * Reads one file and makes it an attachment: inlined as a `data:` URI when it is at most 256 KiB
 * or an image, otherwise uploaded with `upload` and sent as `file://<host path>`. Over 4 MiB throws.
 */
export async function preparePromptFile(file: PromptFileSource, upload: PromptFileUpload): Promise<PreparedPromptFile> {
  if (file.byteSize !== undefined) assertPromptFileSize(file.byteSize, file.fileName);
  const bytes = await readPromptFileBytes(file, PROMPT_FILES_MAX_BYTES);
  assertPromptFileSize(bytes.byteLength, file.fileName);
  const dataUri =
    bytes.length <= PROMPT_INLINE_MAX_BYTES || file.mimeType.startsWith("image/")
      ? `data:${file.mimeType};base64,${base64(bytes)}`
      : undefined;
  let uri = dataUri ?? "";
  if (bytes.length > PROMPT_INLINE_MAX_BYTES) {
    const result = await upload({ fileName: file.fileName, mimeType: file.mimeType, bytes });
    uri = fileUri(result.path);
  }
  return {
    id: attachmentId(),
    name: file.fileName,
    ...(file.subtitle !== undefined ? { subtitle: file.subtitle } : {}),
    mimeType: file.mimeType,
    size: bytes.length,
    part: { uri, name: file.promptName ?? file.fileName },
    ...(file.mimeType.startsWith("image/") && dataUri ? { previewUri: dataUri } : {}),
  };
}

/**
 * Some of a selection could not be attached (an image this device cannot convert, or an upload the connection lost):
 * the message says which and why, and the files that could be are `prepared`.
 */
export class PromptSelectionError extends Error {
  constructor(message: string, readonly prepared: readonly PreparedPromptFile[], cause: unknown) {
    super(message, { cause });
    this.name = "PromptSelectionError";
  }
}

/**
 * Images OpenCode (2.6.7) drops without a word: a model is sent PNG, JPEG, GIF and WebP only. They go as PNG. SVG is
 * left as it is: it is text.
 */
const CONVERTED_IMAGE_TYPES = new Set(["image/heic", "image/heif", "image/tiff", "image/avif", "image/bmp", "image/x-ms-bmp"]);
/** An original is read whole to convert it, so it has its own limit; what is sent still counts against the 4 MiB. */
const CONVERTED_SOURCE_MAX_BYTES = 32 * 1024 * 1024;
/** OpenCode scales images to 1568 px (`media.image` in the host config), so nothing the model sees is lost; a photo that does not fit goes smaller. */
const CONVERTED_EDGES = [1568, 1024];

export type ImageConverter = typeof convertImageToPng;

/** `file` as a PNG when the model cannot read it, at the largest edge that fits `room` bytes. */
async function asModelImage(file: PromptFileSource, room: number, convert: ImageConverter): Promise<PromptFileSource> {
  if (!CONVERTED_IMAGE_TYPES.has(file.mimeType)) return file;
  const original = await readPromptFileBytes(file, CONVERTED_SOURCE_MAX_BYTES);
  if (original.byteLength > CONVERTED_SOURCE_MAX_BYTES) throw promptFileSizeError(file.fileName);
  let bytes = original;
  try {
    for (const edge of CONVERTED_EDGES) {
      bytes = await convert(original, file.mimeType, edge);
      if (bytes.byteLength <= room) break;
    }
  } catch (cause) {
    console.warn(`Could not convert ${file.mimeType} to PNG`, cause);
    throw new Error(`${file.fileName} can't be attached: models read PNG, JPEG, GIF and WebP images, and this device could not convert it.`, { cause });
  }
  return {
    // A folder file keeps `promptName`, its path there.
    ...file,
    fileName: `${file.fileName.replace(/\.[^.]+$/, "")}.png`,
    mimeType: "image/png",
    byteSize: bytes.byteLength,
    readBytes: async () => bytes,
  };
}

/**
 * Prepares a selection: converts the images a model cannot read, then checks it all against the 4 MiB budget
 * (`usedBytes` already in the draft) before uploading anything. A file that cannot be converted or uploaded leaves
 * the rest of the selection: it throws a `PromptSelectionError` that carries them.
 */
export async function preparePromptFiles(
  files: readonly PromptFileSource[],
  upload: PromptFileUpload,
  usedBytes = 0,
  convert: ImageConverter = convertImageToPng,
): Promise<PreparedPromptFile[]> {
  const asIs = files.reduce((sum, file) => sum + (CONVERTED_IMAGE_TYPES.has(file.mimeType) ? 0 : (file.byteSize ?? 0)), 0);
  assertPromptFileSize(usedBytes + asIs, "This selection");
  const buffered: PromptFileSource[] = [];
  const problems: string[] = [];
  let cause: unknown;
  for (const source of files) {
    let file: PromptFileSource;
    try {
      file = await asModelImage(source, PROMPT_FILES_MAX_BYTES - usedBytes, convert);
    } catch (error) {
      cause = error;
      problems.push((error as Error).message);
      continue;
    }
    const bytes = await readPromptFileBytes(file, PROMPT_FILES_MAX_BYTES - usedBytes);
    usedBytes += bytes.length;
    assertPromptFileSize(usedBytes, "This selection");
    buffered.push({ ...file, byteSize: bytes.length, readBytes: async () => bytes });
  }
  const prepared: PreparedPromptFile[] = [];
  const failed: string[] = [];
  for (const file of buffered) {
    try {
      prepared.push(await preparePromptFile(file, upload));
    } catch (error) {
      failed.push(file.fileName);
      cause = error;
    }
  }
  if (failed.length) problems.push(`Could not upload ${failed.join(", ")}: ${cause instanceof Error ? cause.message : String(cause)}`);
  if (problems.length) throw new PromptSelectionError(problems.join(" "), prepared, cause);
  return prepared;
}

/** Inline history and events carry base64 even when the prompt used a host URI. */
export function assertPromptSize(text: string, files: readonly Pick<PreparedPromptFile, "name" | "mimeType" | "size" | "part">[]) {
  const encoded = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).byteLength;
  const bytes =
    encoded(text) +
    files.reduce(
      (sum, file) =>
        sum +
        4 * Math.ceil(file.size / 3) +
        encoded({
          data: "",
          mime: file.mimeType,
          name: file.part.name ?? file.name,
          source: file.part.uri.startsWith("file:") ? { type: "uri", uri: file.part.uri } : { type: "inline" },
        }),
      0,
    );
  if (bytes > PROMPT_TOTAL_MAX_BYTES)
    throw new Error("Prompt text and attachments are too large together. Shorten the text or remove attachments.");
}

/** "src/a.ts" or "src/a.ts · 3-9": a folder file's pill subtitle and prompt name. */
export function folderFileLabel(path: string, selection: FolderFileSelection = { kind: "whole_file" }) {
  return selection.kind === "whole_file" ? path : `${path} · ${selection.startLine}-${selection.endLine}`;
}

/** The lines `selection` covers (all of them for the whole file). */
export function selectFolderFileBytes(bytes: Uint8Array, selection: FolderFileSelection): Uint8Array {
  if (selection.kind === "whole_file") return bytes;
  return new TextEncoder().encode(
    new TextDecoder()
      .decode(bytes)
      .split("\n")
      .slice(selection.startLine - 1, selection.endLine)
      .join("\n"),
  );
}

// Raster images by extension, anything else is generic bytes.
const RASTER_IMAGE_MIME_TYPE_BY_EXTENSION: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".bmp": "image/bmp",
  ".heic": "image/heic",
  ".heif": "image/heif",
  ".avif": "image/avif",
  ".tif": "image/tiff",
  ".tiff": "image/tiff",
};

function fileExtension(path: string): string {
  const normalized = path.split("#", 1)[0]?.split("?", 1)[0] ?? path;
  const index = normalized.lastIndexOf(".");
  return index < 0 ? "" : normalized.slice(index).toLowerCase();
}

/** A path's MIME type as the app guesses it (`getMimeTypeFromPath`): raster images, else octet-stream. */
export function mimeTypeForPath(path: string): string {
  return RASTER_IMAGE_MIME_TYPE_BY_EXTENSION[fileExtension(path)] ?? "application/octet-stream";
}
