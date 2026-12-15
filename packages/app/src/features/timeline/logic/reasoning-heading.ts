/** Longest heading, in code points, ellipsis included. */
const MAX_HEADING_LENGTH = 60;
// Reasoning can be long and this runs on every render of a completed thought. A first line this
// long is prose, so it is not scanned further.
const MAX_HEADING_LINE_LENGTH = 2000;

const BOLD_LINE = /^\*\*((?:(?!\*\*).)+)\*\*$/;
const ATX_HEADING = /^#{1,6}[ \t]+(.+?)(?:[ \t]+#+)?$/;

function plainHeading(source: string): string {
  return source
    .replace(/`([^`]*)`/g, "$1")
    .replace(/\*\*|__/g, "")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/\s+/g, " ")
    .replace(/[:.]$/, "")
    .trim();
}

/**
 * The heading a reasoning block opens with, as plain text bounded for a one-line label: a line that
 * is entirely bold (`**Computing 9 + 18**`) or a Markdown heading (`# Plan`). Bold text that shares
 * its line with other text is emphasis, not a heading.
 */
export function readReasoningHeading(text: string): string | undefined {
  const start = text.search(/\S/);
  if (start < 0) return undefined;
  const window = text.slice(start, start + MAX_HEADING_LINE_LENGTH + 1);
  const lineEnd = window.indexOf("\n");
  if (lineEnd < 0 && window.length > MAX_HEADING_LINE_LENGTH) return undefined;
  const firstLine = (lineEnd < 0 ? window : window.slice(0, lineEnd)).trim();
  const source = (BOLD_LINE.exec(firstLine) ?? ATX_HEADING.exec(firstLine))?.[1];
  if (!source) return undefined;
  const heading = plainHeading(source);
  if (!heading) return undefined;
  const characters = Array.from(heading);
  if (characters.length <= MAX_HEADING_LENGTH) return heading;
  return `${characters
    .slice(0, MAX_HEADING_LENGTH - 1)
    .join("")
    .trimEnd()}…`;
}
