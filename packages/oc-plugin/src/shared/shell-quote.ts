/** `value` as one POSIX shell word: single-quoted, each embedded quote closed, escaped and reopened. */
export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}
