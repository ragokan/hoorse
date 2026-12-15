// The composer's attachments: core's prompt files (model/prompt-files.ts: the 4 MiB budget, the
// size checks, `file:` URIs) plus the draft's ids and the pill labels (getFileTypeLabel).
import type { PreparedPromptFile } from "../../../core";

export {
  assertPromptFileSize,
  assertPromptSize,
  attachmentId as nextAttachmentId,
  fileUri,
  PROMPT_FILES_MAX_BYTES,
} from "../../../core";

/** A file in the draft: `part` is what the prompt sends. */
export type ComposerFile = PreparedPromptFile;

/** The pill's subtitle: the extension upper-cased. */
export function getFileTypeLabel(fileName: string): string | null {
  const dot = fileName.lastIndexOf(".");
  if (dot <= 0 || dot === fileName.length - 1) return null;
  return fileName.slice(dot + 1).toUpperCase();
}
