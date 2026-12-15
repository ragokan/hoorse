/**
 * A file's text split into pages the code viewer renders one at a time, so a large file never
 * becomes one huge code block. A page ends after `maxLines` lines, or before the line that would
 * take it past `maxChars` characters; a single line longer than that continues on the next page.
 */
export interface CodePage {
  /** Offsets into the text. `end` excludes the newline that ends the page. */
  start: number;
  end: number;
  /** One-based numbers of the first and last lines the page shows any of. */
  firstLine: number;
  lastLine: number;
}

interface CodePageLimits {
  maxLines: number;
  maxChars: number;
}

const CODE_PAGE_LIMITS: CodePageLimits = { maxLines: 1_000, maxChars: 64 * 1024 };

export function splitCodePages(text: string, limits = CODE_PAGE_LIMITS): CodePage[] {
  const pages: CodePage[] = [];
  let start = 0;
  let line = 1;
  while (true) {
    const firstLine = line;
    let position = start;
    let lines = 0;
    let end: number;
    let next: number;
    let lastLine: number;
    let nextLine: number;
    while (true) {
      const newline = text.indexOf("\n", position);
      const lineEnd = newline < 0 ? text.length : newline;
      if (lineEnd - start > limits.maxChars) {
        if (lines === 0) {
          // One line longer than a page: show what fits and continue the line on the next page.
          end = start + limits.maxChars;
          next = end;
          lastLine = line;
          nextLine = line;
        } else {
          end = position - 1;
          next = position;
          lastLine = line - 1;
          nextLine = line;
        }
        break;
      }
      lines += 1;
      if (newline < 0) {
        end = text.length;
        next = -1;
        lastLine = line;
        nextLine = line;
        break;
      }
      if (lines === limits.maxLines) {
        end = newline;
        next = newline + 1;
        lastLine = line;
        nextLine = line + 1;
        break;
      }
      line += 1;
      position = newline + 1;
    }
    pages.push({ start, end, firstLine, lastLine });
    if (next < 0) return pages;
    start = next;
    line = nextLine;
  }
}

/** No limits: the desktop Editor holds a file of any length as one page and makes only the rows in view. */
export const WHOLE_FILE_LIMITS = { maxLines: Infinity, maxChars: Infinity };

/** The page holding `line`, or the last page for a line past the end. */
export function codePageForLine(pages: readonly CodePage[], line: number): number {
  const index = pages.findIndex((page) => line <= page.lastLine);
  return index < 0 ? pages.length - 1 : index;
}
