// `/command` and `$skill` hints in a reply: a link to one inserts it into the session's composer. Which spans link
// is file-links.ts's `collectInlineCodePaths` and `linkInlineCode`.

/** Where a pressed link came from (the engine's `sourceType`): written as a link, found in prose, a code span. */
export type LinkSourceType = "markdown" | "text" | "inline-code";

/** A session's hints, offered while its chat can write (session/command-hints.ts). */
export interface CommandHints {
  /** The folder's commands, the client's own included: `/name` in a reply inserts one. */
  names: ReadonlySet<string>;
  /** Its skills: `$id` in a reply inserts one. A `/skill` is no command, so it stays a path. */
  skills: ReadonlySet<string>;
  insert(token: string): void;
}

/** The `/command` or `$skill` a link inserts into the composer, or null when it is something else. */
export function matchCommandLink(
  url: string,
  sourceType: LinkSourceType | undefined,
  hints: Pick<CommandHints, "names" | "skills">,
): string | null {
  const written = sourceType === "markdown" || sourceType === "inline-code";
  // Prose is searched for `$skill` only: a `/word` there is text.
  if (url.startsWith("/")) return written && hints.names.has(url.slice(1)) ? url : null;
  if (url.startsWith("$")) return sourceType && hints.skills.has(url.slice(1)) ? url : null;
  return null;
}