// Bidi controls reorder text; zero-width space, word joiner, BOM and control characters
// other than tab, LF and CR draw as nothing. ZWJ, ZWNJ, variation selectors and tags stay: emoji
// and scripts such as Persian are made of them.
const HIDDEN_CHARACTER =
  /(?![\t\n\r])[\p{Cc}\u061C\u200B\u200E\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF]/gu;

export function hasHiddenCharacters(text: string): boolean {
  return text.search(HIDDEN_CHARACTER) !== -1;
}

/** Writes each hidden character out as `<U+202E>` for display and copying. */
export function showHiddenCharacters(text: string): string {
  return text.replace(HIDDEN_CHARACTER, (character) => {
    const codePoint = character.codePointAt(0) ?? 0;
    return `<U+${codePoint.toString(16).toUpperCase().padStart(4, "0")}>`;
  });
}

/**
 * A label another client chose, as one plain line: hidden characters removed and whitespace,
 * tabs and line breaks included, collapsed to single spaces.
 */
export function plainLabel(text: string): string {
  return text.replace(HIDDEN_CHARACTER, "").replace(/\s+/g, " ").trim();
}
