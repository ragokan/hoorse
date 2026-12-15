
// text-file.tsx (a file other work has in flight) still imports it from here; its import moves to core/ext/format next.
export { formatFileSize } from "../../../core/ext/format";

/**
 * Above this size a file is not read at all; below it, paging bounds what renders. The source's
 * native budget (the web's is 50 MiB): NSH's window runs in the app's one JS runtime.
 */
export const MAX_VIEWABLE_BYTES = 10 * 1024 * 1024;

/**
 * Above this size a Markdown file opens on Source: Preview renders the whole document unpaged. The
 * reader can still switch to it.
 */
export const MAX_PREVIEW_BYTES = 1024 * 1024;
