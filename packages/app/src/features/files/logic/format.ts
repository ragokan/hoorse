/**
 * Above this size a file is not read at all; below it, paging bounds what renders. The native budget
 * (the web's is 50 MiB): NSH's window runs in the app's one JS runtime.
 */
export const MAX_VIEWABLE_BYTES = 10 * 1024 * 1024;

/**
 * Above this size a Markdown file opens on Source: Preview renders the whole document unpaged. The
 * reader can still switch to it.
 */
export const MAX_PREVIEW_BYTES = 1024 * 1024;

/**
 * Above this length a Markdown preview leaves the paths and file names its text only names as text (Markdown's
 * `proseLinks`): in a link-heavy document, finding them takes most of the render and freezes the app for seconds.
 */
export const MAX_PROSE_LINK_LENGTH = 200 * 1024;
