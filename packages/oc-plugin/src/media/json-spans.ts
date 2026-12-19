/**
 * A JSON text read for where its values sit, not for what they are. A request body that is edited
 * by replacing the spans of a few values keeps every other byte as the client wrote it: number
 * precision (1234567890123456789, 1.0), string escapes, key order and whitespace, none of which
 * JSON.parse followed by JSON.stringify preserves. Strings, numbers and literals are not decoded
 * here; a caller reads the few it needs with `stringValue`.
 */

export interface Span {
  /** Index of the value's first character. */
  readonly start: number;
  /** Index after its last character. */
  readonly end: number;
}

interface ObjectSpan extends Span {
  readonly kind: "object";
  /** Decoded keys, in order, beside their values. */
  readonly keys: readonly string[];
  readonly values: readonly Node[];
}

interface ArraySpan extends Span {
  readonly kind: "array";
  readonly items: readonly Node[];
}

interface ScalarSpan extends Span {
  /** A string, or a number, boolean or null. */
  readonly kind: "string" | "other";
}

export type Node = ObjectSpan | ArraySpan | ScalarSpan;

/** The text is not JSON this reader follows (an upstream would refuse it as well). */
export class NotJson extends Error {}

/** Deeper than any request; the recursion stops here instead of at the stack. */
const MAX_DEPTH = 64;
const QUOTE = 34;
const BACKSLASH = 92;
const DELIMITER = /[,}\]\s]/;

function skipSpace(text: string, from: number) {
  let at = from;
  while (at < text.length) {
    const code = text.charCodeAt(at);
    if (code !== 32 && code !== 10 && code !== 13 && code !== 9) break;
    at++;
  }
  return at;
}

/** Index after the string that opens at `from`; escaped quotes are skipped. */
function stringEnd(text: string, from: number) {
  let at = from + 1;
  for (;;) {
    const quote = text.indexOf('"', at);
    if (quote < 0) throw new NotJson("unterminated string");
    let slashes = 0;
    while (quote - 1 - slashes > from && text.charCodeAt(quote - 1 - slashes) === BACKSLASH)
      slashes++;
    if (slashes % 2 === 0) return quote + 1;
    at = quote + 1;
  }
}

/** The decoded contents of a string node. */
export function stringValue(text: string, node: Span): string {
  const raw = text.slice(node.start + 1, node.end - 1);
  if (!raw.includes("\\")) return raw;
  const decoded: unknown = JSON.parse(`"${raw}"`);
  if (typeof decoded !== "string") throw new NotJson("not a string");
  return decoded;
}

function parseValue(text: string, from: number, depth: number): Node {
  if (depth > MAX_DEPTH) throw new NotJson("nested too deep");
  const start = skipSpace(text, from);
  const code = text.charCodeAt(start);
  if (code === QUOTE) return { kind: "string", start, end: stringEnd(text, start) };
  if (code === 123) {
    const keys: string[] = [];
    const values: Node[] = [];
    let at = skipSpace(text, start + 1);
    if (text.charCodeAt(at) === 125) return { kind: "object", start, end: at + 1, keys, values };
    for (;;) {
      at = skipSpace(text, at);
      if (text.charCodeAt(at) !== QUOTE) throw new NotJson("expected a key");
      const key = { start: at, end: stringEnd(text, at) };
      keys.push(stringValue(text, key));
      at = skipSpace(text, key.end);
      if (text.charCodeAt(at) !== 58) throw new NotJson("expected a colon");
      const value = parseValue(text, at + 1, depth + 1);
      values.push(value);
      at = skipSpace(text, value.end);
      const next = text.charCodeAt(at);
      if (next === 125) return { kind: "object", start, end: at + 1, keys, values };
      if (next !== 44) throw new NotJson("expected a comma");
      at++;
    }
  }
  if (code === 91) {
    const items: Node[] = [];
    let at = skipSpace(text, start + 1);
    if (text.charCodeAt(at) === 93) return { kind: "array", start, end: at + 1, items };
    for (;;) {
      const item = parseValue(text, at, depth + 1);
      items.push(item);
      at = skipSpace(text, item.end);
      const next = text.charCodeAt(at);
      if (next === 93) return { kind: "array", start, end: at + 1, items };
      if (next !== 44) throw new NotJson("expected a comma");
      at++;
    }
  }
  let end = start;
  while (end < text.length && !DELIMITER.test(text[end])) end++;
  if (end === start) throw new NotJson("expected a value");
  return { kind: "other", start, end };
}

/** The value `text` holds, with the spans of everything inside it. Throws NotJson. */
export function readSpans(text: string): Node {
  const root = parseValue(text, 0, 0);
  if (skipSpace(text, root.end) !== text.length) throw new NotJson("text after the value");
  return root;
}

/** The value of `key` in an object; the last one wins, as in JSON.parse. */
export function member(node: Node | undefined, key: string): Node | undefined {
  if (node?.kind !== "object") return undefined;
  const at = node.keys.lastIndexOf(key);
  return at < 0 ? undefined : node.values[at];
}

/** The decoded text of a string member, or undefined when it is missing or not a string. */
export function stringMember(text: string, node: Node | undefined, key: string) {
  const value = member(node, key);
  return value?.kind === "string" ? stringValue(text, value) : undefined;
}

export interface Edit extends Span {
  readonly text: string;
}

/** `text` with each span replaced; the spans must not overlap. */
export function applySpans(text: string, edits: readonly Edit[]) {
  const parts: string[] = [];
  let at = 0;
  for (const edit of [...edits].sort((a, b) => a.start - b.start)) {
    if (edit.start < at) throw new Error("overlapping edits");
    parts.push(text.slice(at, edit.start), edit.text);
    at = edit.end;
  }
  parts.push(text.slice(at));
  return parts.join("");
}
