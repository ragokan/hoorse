import "@hoorse/protocol/arktype.config";
import { type } from "arktype";
import { isNonNullObject } from "./guards.js";

// The problem log keeps every warning and error the daemon records until it expires or someone
// deletes it. Identical problems group into one entry, so a loop raises a count instead of filling the
// store. docs/diagnostics-log.md owns the design.

export const ProblemLevelSchema = type("'warn' | 'error'");
export const ProblemSourceSchema = type("'app' | 'desktop' | 'daemon'");

export const ProblemContextSchema = type({
  at: "string",
  /** Present when this occurrence's message differs from its entry's first message. */
  "message?": "string",
  fields: { "[string]": "string" },
});

export const ProblemEntrySchema = type({
  id: "string",
  level: ProblemLevelSchema,
  source: ProblemSourceSchema,
  message: "string",
  stack: "string | null",
  count: "number.integer & number.safe",
  firstSeenAt: "string",
  lastSeenAt: "string",
  /** The latest occurrences, oldest first. */
  contexts: ProblemContextSchema.array(),
});

export const ProblemLogFileSchema = type({
  version: "1",
  entries: ProblemEntrySchema.array(),
  /** Occurrences of new problems turned away because the log was full, since the last clear. */
  refused: "number.integer & number.safe",
});

export type ProblemLevel = typeof ProblemLevelSchema.infer;
export type ProblemSource = typeof ProblemSourceSchema.infer;
export type ProblemContext = typeof ProblemContextSchema.infer;
export type ProblemEntry = typeof ProblemEntrySchema.infer;
export type ProblemLogFile = typeof ProblemLogFileSchema.infer;

/** A single recorded warning or error, redacted and bounded, before it joins its group. */
export interface ProblemOccurrence {
  level: ProblemLevel;
  source: ProblemSource;
  message: string;
  stack: string | null;
  at: string;
  fields: Record<string, string>;
}

export interface ProblemInput {
  level: ProblemLevel;
  source: ProblemSource;
  /** What the caller says went wrong. Empty when the error says it all. */
  message: string;
  error?: unknown;
  /** The stack when there is no error to take it from, such as a console call site. */
  stack?: string | null;
  fields?: Record<string, unknown>;
  at?: Date;
}

export type AddProblemResult = "added" | "merged" | "refused";

export const PROBLEM_CONTEXTS_KEPT = 5;
const MAX_MESSAGE_CHARS = 2_000;
const MAX_STACK_CHARS = 16_000;
// A problem keeps the first MAX_FIELDS fields that have a value, in the order given, and drops the
// rest without a trace. A field whose value is not text, a number or a boolean, `undefined` among
// them, takes no slot.
const MAX_FIELDS = 24;
const MAX_FIELD_CHARS = 500;
const MAX_CAUSE_DEPTH = 5;
const FINGERPRINT_FRAMES = 3;
const REDACTED = "[redacted]";

export function createProblemOccurrence(input: ProblemInput): ProblemOccurrence {
  const described = input.error === undefined ? null : describeProblemError(input.error);
  const message = composeMessage(input.message, described?.summary ?? null);
  const stack = described?.stack ?? input.stack ?? null;
  return {
    level: input.level,
    source: input.source,
    message: truncate(redactText(message), MAX_MESSAGE_CHARS),
    stack: stack === null ? null : truncateMiddle(redactText(stack), MAX_STACK_CHARS),
    at: (input.at ?? new Date()).toISOString(),
    fields: boundFields({ ...described?.fields, ...input.fields }, MAX_FIELD_CHARS),
  };
}

function boundFields(values: Record<string, unknown>, maxChars: number): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const [key, value] of Object.entries(values)) {
    if (Object.keys(fields).length >= MAX_FIELDS) break;
    const text = fieldText(value);
    if (text === null) continue;
    fields[key] = holdsSecret(key, value) ? REDACTED : truncate(redactText(text), maxChars);
  }
  return fields;
}

function composeMessage(message: string, errorSummary: string | null): string {
  const trimmed = message.trim();
  if (!errorSummary) return trimmed || "Unknown problem";
  if (!trimmed || trimmed.includes(errorSummary)) return trimmed || errorSummary;
  return `${trimmed}: ${errorSummary}`;
}

interface DescribedError {
  summary: string;
  stack: string | null;
  fields: Record<string, unknown>;
}

/** Message, full stack with its `cause` chain, and the error's own primitive fields. */
function describeProblemError(error: unknown): DescribedError {
  if (error instanceof Error) {
    return {
      summary: errorHeader(error),
      stack: errorStackWithCauses(error),
      fields: errorFields(error),
    };
  }
  // Typed with what it reads, so the ArkType precompiler knows no validator reaches it.
  const record: { error?: unknown; message?: unknown } | null = isNonNullObject(error)
    ? error
    : null;
  if (record?.error instanceof Error) {
    // A DOM ErrorEvent or a socket error event: the Error inside carries the stack.
    return describeProblemError(record.error);
  }
  if (typeof record?.message === "string" && record.message.trim()) {
    return { summary: record.message.trim(), stack: null, fields: {} };
  }
  return { summary: safeStringify(error), stack: null, fields: {} };
}

function errorHeader(error: Error): string {
  const message = typeof error.message === "string" ? error.message.trim() : "";
  const name = typeof error.name === "string" && error.name ? error.name : "Error";
  if (!message) return name;
  return name === "Error" ? message : `${name}: ${message}`;
}

function errorStackWithCauses(error: Error): string {
  const sections: string[] = [];
  const seen = new Set<unknown>();
  let current: unknown = error;
  let label = "";
  for (let depth = 0; depth <= MAX_CAUSE_DEPTH && current !== undefined; depth += 1) {
    if (seen.has(current)) {
      sections.push(`${label}[circular cause]`);
      break;
    }
    seen.add(current);
    if (!(current instanceof Error)) {
      sections.push(`${label}${safeStringify(current)}`);
      break;
    }
    sections.push(`${label}${errorStack(current)}`);
    const errors: unknown = "errors" in current ? current.errors : undefined;
    if (Array.isArray(errors)) {
      errors.slice(0, MAX_CAUSE_DEPTH).forEach((inner: unknown, index) => {
        const text = inner instanceof Error ? errorStack(inner) : safeStringify(inner);
        sections.push(`Error ${index + 1} of ${errors.length}: ${text}`);
      });
    }
    current = current.cause;
    label = "Caused by: ";
  }
  return sections.join("\n");
}

function errorStack(error: Error): string {
  const header = `${typeof error.name === "string" && error.name ? error.name : "Error"}: ${error.message}`;
  const stack = typeof error.stack === "string" ? error.stack.trim() : "";
  if (!stack) return header;
  // V8 and Hermes start the stack with the header; JavaScriptCore and Firefox list frames only.
  return stack.includes(error.message) ? stack : `${header}\n${stack}`;
}

function errorFields(error: Error): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(error)) {
    if (key === "name" || key === "message" || key === "stack" || key === "cause") continue;
    if (fieldText(value) !== null) fields[key] = value;
  }
  return fields;
}

// A boolean under a secret-like name (`hasToken: false`) holds no credential, and redacting it
// hides the one thing the entry says. Text, a number or a bigint can carry one: a numeric
// password or PIN is still a password, and pino writes a bigint as a number.
function holdsSecret(key: string, value: unknown): boolean {
  return SECRET_KEY.test(key) && typeof value !== "boolean";
}

function fieldText(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    return String(value);
  }
  return null;
}

// Keys whose value is a secret wherever it appears: a context field, `key=value`, or JSON.
const SECRET_KEY =
  /pass(word|phrase)?|secret|token|authori[sz]ation|cookie|credential|api[-_]?key|private[-_]?key|bcrypt/i;
// The words that make a key secret in free text. Every `pass` is one (`password`, `passphrase`,
// `passcode`, `passHash`, `pass_hash`, a bare `pass`) unless what follows makes it an ordinary
// word: `passed: 12`, `passing: true`.
const SECRET_WORDS = String.raw`pass(?!ed|es|ing|age|ive|enger|port|through|erby|able|ion)|secret|tokens?|authori[sz]ation|cookie|credential|api[-_]?key|private[-_]?key`;
// A key, from its secret word to the end of the name. It starts at the word: a prefix such as
// `has` or `input` is looked up afterwards (`keyPrefix`), because a pattern that opens with
// `[\w.-]{0,64}` runs 64 steps at every character of a long word.
const KEY = String.raw`(?:${SECRET_WORDS})[\w.-]{0,64}`;

// How the text is redacted. Every matcher below (a shape such as a JWT, a flag's value, a key's
// value, the lines under a header or a YAML key) reads the text as it came in and reports the spans
// it would replace. The spans are merged, and each merged span is replaced once. No matcher sees
// another's output, so none can erase the key, or the quote, that another needs to find its value:
// a flag's quote that never closes pairs with the next quote, wherever that is, and the password
// after it is still found by its own key.
//
// Redaction also runs on the daemon's event loop, on text a client chose, before the text is cut to
// size, so every matcher reads each character a bounded number of times. Two kinds do:
//   - regular expressions in which every quantifier is bounded, or is one run of a character class
//     that the match ends on or that is followed by a different class. None looks ahead or back
//     over an unbounded run, and a failed start never costs more than the run it began in (a match
//     that can fail after reading to the end of the line, such as `[ \t]*` before a lookahead,
//     takes quadratic time over a line of blanks);
//   - `ownedLineSpans`, which reads each line once.
// `redaction time` in problem-log.test.ts holds both to that.

// The whitespace JSON allows between its tokens, newlines included, and its escaped form, which is
// what a pretty-printed JSON string holds. A JSON string inside another escapes the backslashes of
// the one inside it, so the escaped form has a backslash for each level, and a quote has 2^n - 1.
const JSON_BLANK = String.raw`(?:\s|\\+[nrt])`;
// Whitespace that keeps to its line: what `\s` matches except the four line terminators, which are
// the line ends (`isBreak`). A non-breaking space, an ideographic space or a thin space after a key
// is a blank, as it is in a regex's `\s`.
const BLANK = String.raw`[^\S\n\r\u2028\u2029]`;
// What follows a key: its `:` or `=` and the blanks around them. A key in quotes is JSON, which
// allows whitespace of any kind around the colon, and the quotes may be escaped. A bare key keeps
// to its line, so a newline after `password:` starts no value of its own (`Enter password:` and
// the line after it is prose); `ownedLineSpans` reads the YAML value under such a key.
const SEPARATOR = String.raw`(?:\\*["']${JSON_BLANK}{0,64}[:=]${JSON_BLANK}{0,64}|${BLANK}{0,16}[:=]${BLANK}{0,16})`;
// The patterns have no anchor, so each starts at every character: unbounded runs around the key
// word made them quadratic, and a 40 KB word in a reported stack held the daemon for seconds.
//
// The value after the key is whatever follows it, whatever its characters, in one of two forms:
//   1. quoted (group 2 is the opening quote): `quotedValueEnd` finds its closing quote;
//   2. bare (group 3): up to a blank, quote, comma, semicolon, ampersand or closing brace, which is
//      where `KEY=v`, a query string and JSON end it. A backslash takes the character after it
//      along (`foo\ bar`), unless that is a quote.
const SECRET_ASSIGNMENT = new RegExp(
  String.raw`(${KEY}${SEPARATOR})(?:(\\*["'])|(?!\[redacted\])((?:[^\s"',;&}\\]|\\[^"'\r\n\u2028\u2029])+))`,
  "gi",
);
// A command-line flag takes its value after a blank: `--password hunter2`, `--token "two words"`.
// `--password=v` is the assignment's. A following flag is no value.
const SECRET_FLAG = new RegExp(
  String.raw`((?:^|\s)--?[\w-]{0,64}(?:${SECRET_WORDS})[\w-]{0,64}${BLANK}+)(?!-|\[redacted\])(?:(\\*["'])|(\S+))`,
  "gi",
);
// The assignments that are no secret, though their key holds a secret word:
//  - a bare `true` or `false` after a `has<Something>` key, such as `hasToken: false`.
//    `password=false`, `token: true` and `password=null` still go, and so does
//    `hasToken=false-secret`, since the value must be the whole word. A dot starts a path
//    (`req.hasCredentials`); a hyphen joins words, so `password-hasToken=false` goes;
//  - a number under a token count (`inputTokens: 1200`, `max_tokens=4096`, `tokenCount: 5`), unless
//    the key names another secret as well;
//  - the line, or line and column, after a source file whose name holds the word
//    (`token-store.js:10:3`): the key swallowed the name up to the colon, and a stack frame has no
//    blank after it, where `password: 12:34` has one.
const FLAG_KEY = /(?:^|[^\w-])has[A-Z]\w*(?:\\*["'])?\s*[:=]\s*$/;
const TOKEN_COUNT_KEY =
  /tokens|token[_-]?(?:count|limit|budget|usage|total|max|used|window|length|size)/i;
const NON_TOKEN_SECRET_WORD =
  /pass|secret|authori[sz]ation|cookie|credential|api[-_]?key|private[-_]?key/i;
const NUMBER = /^\d+(?:\.\d+)?$/;
const SOURCE_FILE_KEY =
  /\.(?:[cm]?[jt]sx?|json|py|rb|go|rs|java|kt|swift|php|sh|ya?ml|toml|vue|svelte|mdx?|c|cc|cpp|h|hpp):$/i;
const SOURCE_LOCATION = /^\d+(?::\d+)?\)?$/;

/** Spans are a flat list, `[start, end, start, end, …]`, in order of start, each replaced whole. */
type Spans = number[];

function spanAt(spans: Spans, index: number): number {
  return spans[index] ?? 0;
}

interface Shape {
  pattern: RegExp;
  /** The part of a match that is the secret, or null when the match is none. */
  span: (match: RegExpExecArray) => [start: number, end: number] | null;
}

function wholeMatch(match: RegExpExecArray): [number, number] {
  return [match.index, match.index + match[0].length];
}

/** The first group, which ends the match, or ends it but for `tail` characters. */
function lastGroup(match: RegExpExecArray, tail = 0): [number, number] {
  const end = match.index + match[0].length - tail;
  return [end - (match[1] ?? "").length, end];
}

// Secrets that have a shape of their own, with no key to name them.
const SHAPES: Shape[] = [
  { pattern: /\b(?:bearer|basic)\s+([A-Za-z0-9._~+/=-]{6,})/gi, span: (match) => lastGroup(match) },
  { pattern: /\bhoorse\.bearer\.([^\s"',]+)/gi, span: (match) => lastGroup(match) },
  { pattern: /\$2[abxy]?\$\d{2}\$[./A-Za-z0-9]{53}/g, span: wholeMatch },
  // A JWT is three runs of word characters and hyphens. A start that fails reads to the end of its
  // first run, and so would every start after a hyphen inside that run, so a failing start takes
  // the run along (the second alternative) and the next start comes after it.
  {
    pattern: /\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}|\beyJ[\w-]*/g,
    span: (match) => (match[0].includes(".") ? wholeMatch(match) : null),
  },
  // A password in a URL: the user may be empty (`redis://:password@host`). A scheme is short, and
  // an unbounded one would start a long scan at every dot of a long word.
  {
    pattern: /\b[a-z][a-z0-9+.-]{0,31}:\/\/([^\s/@:]*:[^\s/@]+)@/gi,
    span: (match) => lastGroup(match, 1),
  },
  // Anthropic and OpenAI, GitHub, Slack and AWS access key ids.
  {
    pattern:
      /\b(?:sk-(?:ant-)?[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|A[KS]IA[A-Z0-9]{16}\b)/g,
    span: wholeMatch,
  },
];

function shapeSpans(text: string, shape: Shape): Spans {
  const spans: Spans = [];
  shape.pattern.lastIndex = 0;
  for (let match = shape.pattern.exec(text); match !== null; match = shape.pattern.exec(text)) {
    const span = shape.span(match);
    if (span !== null) spans.push(span[0], span[1]);
  }
  return spans;
}

/** Removes passwords, tokens, auth headers, keys and bcrypt hashes from free text. */
export function redactText(text: string): string {
  const { direct, owned } = ownedLineSpans(text);
  const lists = [
    ...SHAPES.map((shape) => shapeSpans(text, shape)),
    valueSpans(text, SECRET_FLAG, false),
    valueSpans(text, SECRET_ASSIGNMENT, true),
    direct,
    owned,
  ];
  return replaceSpans(text, lists.reduce(mergeSpans, []))
    .replace(/\/(?:home|Users)\/[^\s/\\"'<>:)]+/g, "[home]")
    .replace(/\/(?:var\/)?root(?=\/|[\s"'<>:)]|$)/g, "[home]")
    .replace(/[A-Za-z]:\\Users\\[^\s/\\"'<>:)]+/gi, "[home]");
}

function mergeSpans(first: Spans, second: Spans): Spans {
  if (second.length === 0) return first;
  if (first.length === 0) return inOrder(second);
  const spans: Spans = [];
  const right = inOrder(second);
  let leftIndex = 0;
  let rightIndex = 0;
  while (leftIndex < first.length || rightIndex < right.length) {
    const fromLeft =
      rightIndex >= right.length ||
      (leftIndex < first.length && spanAt(first, leftIndex) <= spanAt(right, rightIndex));
    const source = fromLeft ? first : right;
    const index = fromLeft ? leftIndex : rightIndex;
    spans.push(spanAt(source, index), spanAt(source, index + 1));
    if (fromLeft) leftIndex += 2;
    else rightIndex += 2;
  }
  return spans;
}

function inOrder(spans: Spans): Spans {
  for (let index = 2; index < spans.length; index += 2) {
    if (spanAt(spans, index) < spanAt(spans, index - 2)) {
      const pairs: Array<[number, number]> = [];
      for (let at = 0; at < spans.length; at += 2)
        pairs.push([spanAt(spans, at), spanAt(spans, at + 1)]);
      return pairs.sort((a, b) => a[0] - b[0]).flat();
    }
  }
  return spans;
}

function replaceSpans(text: string, spans: Spans): string {
  let result = "";
  let copied = 0;
  let start = -1;
  let end = -1;
  for (let index = 0; index < spans.length; index += 2) {
    const next = spanAt(spans, index);
    if (start >= 0 && next <= end) {
      end = Math.max(end, spanAt(spans, index + 1));
      continue;
    }
    if (start >= 0) {
      result += text.slice(copied, start) + REDACTED;
      copied = end;
    }
    start = next;
    end = spanAt(spans, index + 1);
  }
  if (start < 0) return text;
  return result + text.slice(copied, start) + REDACTED + text.slice(end);
}

function isNoSecret(key: string, value: string): boolean {
  if ((value === "true" || value === "false") && FLAG_KEY.test(key)) return true;
  if (NUMBER.test(value) && TOKEN_COUNT_KEY.test(key) && !NON_TOKEN_SECRET_WORD.test(key)) {
    return true;
  }
  return SOURCE_LOCATION.test(value) && SOURCE_FILE_KEY.test(key);
}

const KEY_CHARACTER = /[\w.-]/;

/** Whitespace that is not a line end: the regex class `BLANK`, a code at a time. */
function isBlank(char: string | undefined): boolean {
  if (char === undefined) return false;
  const code = char.charCodeAt(0);
  return (
    code === 0x20 ||
    (code >= 0x09 && code <= 0x0c && code !== 0x0a) ||
    code === 0xa0 ||
    code === 0x1680 ||
    (code >= 0x2000 && code <= 0x200a) ||
    code === 0x202f ||
    code === 0x205f ||
    code === 0x3000 ||
    code === 0xfeff
  );
}

/** A line end: JavaScript's four line terminators, which `\s` matches and `.` does not. */
function isBreak(char: string | undefined): boolean {
  return char === "\n" || char === "\r" || char === "\u2028" || char === "\u2029";
}

function isQuote(char: string | undefined): boolean {
  return char === '"' || char === "'";
}

function skipBlanks(text: string, from: number, limit = Infinity): number {
  let index = from;
  while (isBlank(text[index]) && index - from < limit) index += 1;
  return index;
}

function lineEnd(text: string, from: number): number {
  let index = from;
  while (index < text.length && !isBreak(text[index])) index += 1;
  return index;
}

/** The same, for a caller that asks about every key on a line: the line is read once. */
function lineEndReader(text: string): (index: number) => number {
  let from = 0;
  let to = -1;
  return (index) => {
    if (index < from || index > to) {
      from = index;
      to = lineEnd(text, index);
    }
    return to;
  };
}

function nextLineStart(text: string, end: number): number {
  return text[end] === "\r" && text[end + 1] === "\n" ? end + 2 : end + 1;
}

function lineStartOf(text: string, index: number): number {
  let start = index;
  while (start > 0 && !isBreak(text[start - 1])) start -= 1;
  return start;
}

// A quoted password is one value however many words it has, and its quote is as long as the
// string it sits in is deeply nested, so a regex can't tell where it ends. A bound keeps a quote
// that never closes from reading the rest of a large text for every key before it. It grows with
// the quote, since a quote inside the value is escaped as long again.
const MAX_QUOTED_VALUE = 4096;
const QUOTED_VALUE_PER_ESCAPE = 64;

/**
 * Where the quoted value that opened with `delimiter` ends, and whether a closing delimiter ended
 * it, or null when it holds nothing.
 *
 * The delimiter is the quote and the backslashes before it: none in plain text, one for JSON in a
 * JSON string, three one level further, 2^n - 1 for n levels, however many that is. A run of
 * backslashes before a quote closes the value when its length is the delimiter's plus a multiple
 * of twice that and one (`\"` closes at one, but `\\\"` is an escaped quote inside it); any other
 * run escapes the quote. A value that never closes within the bound ends with its line, and
 * `singleLine` ends it there even when a quote further on would close it. `lineEndAt` finds the
 * end of that line.
 */
function quotedValueEnd(
  text: string,
  from: number,
  delimiter: string,
  singleLine: boolean,
  lineEndAt: (index: number) => number,
): { contentEnd: number; end: number; closed: boolean } | null {
  const quote = delimiter.slice(-1);
  const escapes = delimiter.length - 1;
  const period = 2 * (escapes + 1);
  const limit = Math.min(text.length, from + MAX_QUOTED_VALUE + QUOTED_VALUE_PER_ESCAPE * escapes);
  let index = from;
  while (index < limit) {
    let run = 0;
    while (text[index + run] === "\\") run += 1;
    const after = index + run;
    if (text[after] === quote && run % period === escapes) {
      const contentEnd = after - escapes;
      if (contentEnd <= from) return null;
      // Quotes side by side are one value: YAML escapes a single quote by doubling it, and a shell
      // joins `'a''b'` into one word.
      if (escapes === 0 && text[after + 1] === quote) {
        index = after + 2;
        continue;
      }
      return { contentEnd, end: after + 1, closed: true };
    }
    if (singleLine && isBreak(text[after])) break;
    index = after + 1;
  }
  const end = lineEndAt(from);
  return end > from ? { contentEnd: end, end, closed: false } : null;
}

/**
 * The end of the line when a YAML block scalar's marker starts at `from`, or -1: `|` or `>`, an
 * indentation digit and a chomping sign, then only blanks or a comment.
 */
function blockMarkerEnd(text: string, from: number, lineEndAt: (index: number) => number): number {
  if (text[from] !== "|" && text[from] !== ">") return -1;
  let index = from + 1;
  for (let modifiers = 0; modifiers < 2 && /[0-9+-]/.test(text[index] ?? ""); modifiers += 1) {
    index += 1;
  }
  const blanksStart = index;
  index = skipBlanks(text, index);
  if (index >= text.length || isBreak(text[index])) return index;
  return text[index] === "#" && index > blanksStart ? lineEndAt(index) : -1;
}

/** The part of a key's name before its secret word, which the exemptions read (`has`, `input`). */
function keyPrefix(text: string, wordIndex: number): string {
  let start = wordIndex;
  while (start > 0 && wordIndex - start < 64 && KEY_CHARACTER.test(text[start - 1] ?? "")) {
    start -= 1;
  }
  return text.slice(start, wordIndex);
}

/**
 * The spans of the values `pattern` finds. Group 1 of a match is everything before the value,
 * group 2 the opening quote of a quoted value and group 3 a bare one. `named` says group 1 starts
 * at a key's secret word, so the rest of the name is read from `text`.
 *
 * A quoted value is no reason to skip what is inside it: a quote that is never closed pairs with
 * the next one, and the keys it takes in are each found on their own.
 */
function valueSpans(text: string, pattern: RegExp, named: boolean): Spans {
  const spans: Spans = [];
  const lineEndAt = lineEndReader(text);
  let commentEnd = 0;
  pattern.lastIndex = 0;
  for (let match = pattern.exec(text); match !== null; match = pattern.exec(text)) {
    const [whole, head = "", delimiter, bare = ""] = match;
    const end = match.index + whole.length;
    if (delimiter !== undefined) {
      const quoted = quotedValueEnd(text, end, delimiter, false, lineEndAt);
      if (quoted !== null) spans.push(end, quoted.contentEnd);
      continue;
    }
    if (isNoSecret(named ? keyPrefix(text, match.index) + head : head, bare)) continue;
    // A marker that follows a `:` and ends its line opens a block scalar, whose lines
    // `ownedLineSpans` takes, and the marker stays. After a `=`, or with anything else on the line,
    // it is a value. A key inside a marker's comment is the comment's, not a marker.
    const valueStart = end - bare.length;
    if (named && valueStart >= commentEnd && head.trimEnd().endsWith(":")) {
      const marker = blockMarkerEnd(text, valueStart, lineEndAt);
      if (marker >= 0) {
        commentEnd = marker;
        continue;
      }
    }
    spans.push(valueStart, end);
  }
  return spans;
}

// A header and a YAML key own what is indented under them. Their lines are read once, in order,
// with the headers and keys still open kept on stacks by their indentation, so a line that is
// under an owner is known without looking back, and an owner that is inside another is found
// whether or not the one around it ends first.

interface Owner {
  /** The column the owner's own line is indented to: what is deeper than it is under it. */
  indent: number;
  /** Where its redaction starts, or -1 until the first line under it is read. */
  start: number;
  /** Where it ends so far: the end of the last line under it. */
  end: number;
  closed: boolean;
}

interface Line {
  start: number;
  textStart: number;
  stop: number;
  /** Where the line's first key starts, after the dashes of a YAML list; -1 until read. */
  column: number;
}

interface OwnerState {
  /** Quoted headers that close on their line. */
  direct: Spans;
  all: Owner[];
  /** The owners that are open, by indent from the outermost: those that end at a blank line... */
  plain: Owner[];
  /** ...and the block scalars, which keep blank lines. */
  block: Owner[];
  /** The owners that have no line under them yet. */
  waiting: Owner[];
  /** The plain owners made on the line before, whose first line is not a stack frame. */
  fresh: Owner[];
  /** The end of the last line that is under an owner. */
  lastOwnedEnd: number;
}

const OWNER = new RegExp(SECRET_WORDS, "gi");
const HEADER_WORD = /^(?:authori[sz]ation|cookie)$/i;

function startsStackFrame(text: string, at: number): boolean {
  return text[at] === "a" && text[at + 1] === "t" && /\s/.test(text[at + 2] ?? "");
}

function listColumn(text: string, line: Line): number {
  if (line.column < 0) {
    let column = line.textStart;
    while (text[column] === "-" && isBlank(text[column + 1])) column = skipBlanks(text, column + 1);
    line.column = column;
  }
  return line.column;
}

/** The column the key's own line is indented to, which is where its siblings and children split. */
function keyIndent(text: string, line: Line, keyStart: number): number {
  // In a YAML list the first key follows the dash (`- password: |`), and its siblings line up
  // with it, not with the dash.
  const column = listColumn(text, line);
  let nameStart = keyStart;
  while (
    nameStart > column &&
    keyStart - nameStart < 64 &&
    KEY_CHARACTER.test(text[nameStart - 1] ?? "")
  ) {
    nameStart -= 1;
  }
  if (isQuote(text[nameStart - 1])) nameStart -= 1;
  return (nameStart === column ? column : line.textStart) - line.start;
}

function openOwner(state: OwnerState, owner: Owner, block: boolean): void {
  state.all.push(owner);
  (block ? state.block : state.plain).push(owner);
  if (owner.start < 0) state.waiting.push(owner);
  if (!block) state.fresh.push(owner);
}

function closeOwner(state: OwnerState, owner: Owner): void {
  owner.closed = true;
  if (owner.start >= 0) owner.end = Math.max(owner.end, state.lastOwnedEnd);
}

/** Closes the owners on top of `stack` that a line indented to `indent` is not under. */
function closeNotUnder(state: OwnerState, stack: Owner[], indent: number): void {
  for (let top = stack.at(-1); top !== undefined && top.indent >= indent; top = stack.at(-1)) {
    stack.pop();
    closeOwner(state, top);
  }
}

/**
 * What a line does to the owners that are open, before the headers and keys on it open their own:
 * a blank line ends every owner but a block scalar, a line that is not deeper ends the owners it
 * is not under, and the first line under an owner is where its redaction starts.
 */
function readLine(text: string, state: OwnerState, line: Line): void {
  if (line.textStart === line.stop) {
    for (let owner = state.plain.pop(); owner !== undefined; owner = state.plain.pop()) {
      closeOwner(state, owner);
    }
    state.fresh = [];
    return;
  }
  // A stack frame under a key is no value, so an error message that ends in `password:` keeps its
  // stack. Only the first line can be one, since a line after the value is the value's.
  if (state.fresh.length > 0 && startsStackFrame(text, line.textStart)) {
    for (let count = state.fresh.length; count > 0; count -= 1) {
      const owner = state.plain.pop();
      if (owner !== undefined) closeOwner(state, owner);
    }
  }
  state.fresh = [];
  const indent = line.textStart - line.start;
  closeNotUnder(state, state.block, indent);
  closeNotUnder(state, state.plain, indent);
  if (state.plain.length === 0 && state.block.length === 0) return;
  for (const owner of state.waiting) {
    if (!owner.closed && owner.start < 0) owner.start = line.textStart;
  }
  state.waiting = [];
  state.lastOwnedEnd = line.stop;
}

/** Where a header's name starts, and whether a quote opens right before it, or null when none. */
function headerName(
  text: string,
  wordStart: number,
  word: string,
): { start: number; quoted: boolean } | null {
  if (!HEADER_WORD.test(word)) return null;
  const prefix = word.toLowerCase().startsWith("c") ? "set-" : "proxy-";
  const prefixStart = wordStart - prefix.length;
  const start =
    prefixStart >= 0 && text.slice(prefixStart, wordStart).toLowerCase() === prefix
      ? prefixStart
      : wordStart;
  const before = text[start - 1];
  const quoted = isQuote(before);
  return !quoted && KEY_CHARACTER.test(before ?? "") ? null : { start, quoted };
}

/** A value that opens with a quote, or a backslash before one, is the assignment's to redact. */
function opensQuote(char: string | undefined): boolean {
  return isQuote(char) || char === "\\";
}

/**
 * A header inside a quoted string: its value ends at the quote that closes the string, on its line.
 * When the line holds no closing quote the string goes on over the lines folded under it.
 */
function quotedHeader(
  text: string,
  state: OwnerState,
  line: Line,
  nameStart: number,
  valueStart: number,
): void {
  let delimiterStart = nameStart - 1;
  while (delimiterStart > 0 && text[delimiterStart - 1] === "\\") delimiterStart -= 1;
  const delimiter = text.slice(delimiterStart, nameStart);
  const value = quotedValueEnd(text, valueStart, delimiter, true, () => line.stop);
  if (value === null) return;
  if (value.closed) {
    state.direct.push(valueStart, value.contentEnd);
    return;
  }
  const indent = keyIndent(text, line, nameStart);
  openOwner(state, { indent, start: valueStart, end: line.stop, closed: false }, false);
}

/**
 * An HTTP header's value is a scheme and a credential (`Bearer x`), a list (`Cookie: a=1; b=2`) or
 * parameters (`Digest username="x", response="y"`), so it goes whole: to the end of its line and
 * the lines folded under it, or on the next line when the line has none. Inside a quoted string
 * (`curl -H "Authorization: Bearer x" url`) it ends at the quote that closes the string. A value
 * that opens with a quote is JSON or an object print, and the assignment redacts it to its own
 * closing quote. Returns whether the word is a header's name.
 */
function headerCandidate(
  text: string,
  state: OwnerState,
  line: Line,
  wordStart: number,
  word: string,
): boolean {
  const name = headerName(text, wordStart, word);
  if (name === null) return false;
  const colon = skipBlanks(text, wordStart + word.length, 16);
  if (text[colon] !== ":") return false;
  const valueStart = skipBlanks(text, colon + 1);
  const atEnd = valueStart >= line.stop;
  if (!atEnd && opensQuote(text[valueStart])) return true;
  if (name.quoted) {
    if (!atEnd) quotedHeader(text, state, line, name.start, valueStart);
    return true;
  }
  const indent = keyIndent(text, line, name.start);
  const owner = {
    indent,
    start: atEnd ? -1 : valueStart,
    end: atEnd ? -1 : line.stop,
    closed: false,
  };
  openOwner(state, owner, false);
  return true;
}

/**
 * A YAML key with no value on its line: its value is the lines indented under it, the next line
 * or the lines of a block scalar (`password: |`), and the siblings after them are not its. A key
 * may be quoted (`"password": |`); its value on the next line is JSON's, which the assignment
 * redacts, and only a block scalar is YAML's. Returns whether it opened a block scalar, whose
 * marker and comment are all that is left of its line.
 */
function keyCandidate(
  text: string,
  state: OwnerState,
  line: Line,
  wordStart: number,
  wordEnd: number,
): boolean {
  let index = wordEnd;
  while (index - wordEnd < 64 && KEY_CHARACTER.test(text[index] ?? "")) index += 1;
  const quotedKey = isQuote(text[index]);
  if (quotedKey) index += 1;
  const colon = skipBlanks(text, index, 16);
  if (text[colon] !== ":") return false;
  const valueStart = skipBlanks(text, colon + 1);
  const atEnd = valueStart >= line.stop;
  const marker = atEnd ? -1 : blockMarkerEnd(text, valueStart, () => line.stop);
  if (quotedKey ? marker < 0 : !atEnd && marker < 0) return false;
  const indent = keyIndent(text, line, wordStart);
  openOwner(state, { indent, start: -1, end: -1, closed: false }, marker >= 0);
  return marker >= 0;
}

/**
 * The spans that sit under headers and YAML keys: `direct` for the quoted headers that close on
 * their line, `owned` for the rest, from the first line under an owner to the last.
 */
function ownedLineSpans(text: string): { direct: Spans; owned: Spans } {
  const state: OwnerState = {
    direct: [],
    all: [],
    plain: [],
    block: [],
    waiting: [],
    fresh: [],
    lastOwnedEnd: -1,
  };
  OWNER.lastIndex = 0;
  let word = OWNER.exec(text);
  let lineStart = 0;
  while (lineStart < text.length) {
    if (state.plain.length === 0 && state.block.length === 0) {
      // Nothing is open, so the lines before the next secret word hold nothing.
      state.waiting = [];
      state.fresh = [];
      if (word === null) break;
      lineStart = lineStartOf(text, word.index);
    }
    const textStart = skipBlanks(text, lineStart);
    const line: Line = { start: lineStart, textStart, stop: lineEnd(text, textStart), column: -1 };
    readLine(text, state, line);
    let inComment = false;
    while (word !== null && word.index < line.stop) {
      // After a block scalar's marker only its comment is left of the line, and a key in a comment
      // is no key: it would own the lines under the scalar's key, and its siblings with them.
      // The values and shapes in the comment are still found, by their own matchers.
      if (!inComment) {
        const wordEnd = word.index + word[0].length;
        inComment =
          !headerCandidate(text, state, line, word.index, word[0]) &&
          keyCandidate(text, state, line, word.index, wordEnd);
      }
      word = OWNER.exec(text);
    }
    lineStart = nextLineStart(text, line.stop);
  }
  for (const owner of [...state.plain, ...state.block]) closeOwner(state, owner);
  const owned: Spans = [];
  for (const owner of state.all) {
    if (owner.start >= 0 && owner.end > owner.start) owned.push(owner.start, owner.end);
  }
  return { direct: state.direct, owned };
}

function truncate(text: string, max: number): string {
  return text.length <= max
    ? text
    : `${text.slice(0, max)}… [${text.length - max} more characters]`;
}

// Keeps both the throw site at the top and the root cause at the bottom of a long chain.
function truncateMiddle(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = Math.floor(max * 0.7);
  const tail = max - head;
  return `${text.slice(0, head)}\n… [${text.length - max} characters cut] …\n${text.slice(-tail)}`;
}

function safeStringify(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    const seen = new WeakSet<object>();
    const json = JSON.stringify(value, (_key, nested: unknown) => {
      if (typeof nested === "bigint") return String(nested);
      if (nested !== null && typeof nested === "object") {
        if (seen.has(nested)) return "[Circular]";
        seen.add(nested);
      }
      return nested;
    });
    return typeof json === "string" ? json : String(value);
  } catch {
    try {
      return String(value);
    } catch {
      return "[unserializable value]";
    }
  }
}

/**
 * Identical problems share a fingerprint: level, source, the message with ids and numbers
 * masked, the top stack frames, and the message of each cause.
 */
function problemFingerprint(
  occurrence: Pick<ProblemOccurrence, "level" | "source" | "message" | "stack">,
): string {
  const parts = [occurrence.level, occurrence.source, maskVariableText(occurrence.message)];
  if (occurrence.stack) {
    const lines = occurrence.stack.split("\n");
    let frames = 0;
    let inTopError = true;
    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed.startsWith("Caused by: ")) {
        inTopError = false;
        parts.push(maskVariableText(trimmed));
      } else if (inTopError && frames < FINGERPRINT_FRAMES && isStackFrame(trimmed)) {
        parts.push(trimmed);
        frames += 1;
      }
    }
  }
  return hashText(parts.join("\n"));
}

function isStackFrame(line: string): boolean {
  return line.startsWith("at ") || /^[^\s]*@\S+:\d+/.test(line);
}

// Ids, hashes and counts vary between occurrences of one problem.
function maskVariableText(text: string): string {
  return text
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "<id>")
    .replace(/\b(?=[\w-]*\d)(?=[\w-]*[a-z])[\w-]{8,}\b/gi, "<id>")
    .replace(/\d+/g, "<n>")
    .slice(0, 400);
}

// cyrb53: a fast 53-bit string hash, plenty for a few thousand groups.
function hashText(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/** The in-memory form of a problem log. Owners load it once, mutate it, and persist the file. */
export interface ProblemLog {
  readonly maxBytes: number;
  entries: Map<string, ProblemEntry>;
  entryBytes: Map<string, number>;
  bytes: number;
  refused: number;
}

export function createProblemLog(input: {
  file: ProblemLogFile | null;
  maxBytes: number;
}): ProblemLog {
  const log: ProblemLog = {
    maxBytes: input.maxBytes,
    entries: new Map(),
    entryBytes: new Map(),
    bytes: 0,
    refused: input.file?.refused ?? 0,
  };
  for (const entry of input.file?.entries ?? []) {
    const size = problemBytes(entry);
    log.entries.set(entry.id, entry);
    log.entryBytes.set(entry.id, size);
    log.bytes += size;
  }
  return log;
}

/**
 * Groups an occurrence into its entry. A new problem that would take the log past its ceiling is
 * refused and counted; existing entries keep counting, and nothing old is ever dropped.
 */
export function addProblem(
  log: ProblemLog,
  occurrence: ProblemOccurrence,
  options: { maxBytes?: number } = {},
): AddProblemResult {
  return mergeProblem(
    log,
    {
      id: "",
      level: occurrence.level,
      source: occurrence.source,
      message: occurrence.message,
      stack: occurrence.stack,
      count: 1,
      firstSeenAt: occurrence.at,
      lastSeenAt: occurrence.at,
      contexts: [{ at: occurrence.at, fields: occurrence.fields }],
    },
    options,
  );
}

/**
 * Merges a group of occurrences into the log: its count adds up, its contexts join the latest
 * ones. The id is always recomputed, so a delta from another process can't pick its own.
 * Context messages are relative to the delta's own message.
 */
export function mergeProblem(
  log: ProblemLog,
  delta: ProblemEntry,
  /** A lower ceiling for this merge, when the log shares space with others. */
  options: { maxBytes?: number } = {},
): AddProblemResult {
  const id = problemFingerprint(delta);
  const contexts = delta.contexts.map((context) =>
    toContext({ context, contextMessage: context.message ?? delta.message }),
  );
  const existing = log.entries.get(id);
  if (existing) {
    const entry: ProblemEntry = {
      ...existing,
      count: existing.count + delta.count,
      firstSeenAt:
        delta.firstSeenAt < existing.firstSeenAt ? delta.firstSeenAt : existing.firstSeenAt,
      lastSeenAt: delta.lastSeenAt > existing.lastSeenAt ? delta.lastSeenAt : existing.lastSeenAt,
      contexts: [
        ...existing.contexts,
        ...contexts.map((context) => relativeContext(context, existing.message)),
      ]
        .sort((a, b) => a.at.localeCompare(b.at))
        .slice(-PROBLEM_CONTEXTS_KEPT),
    };
    const before = log.entryBytes.get(id) ?? 0;
    const room = Math.min(log.maxBytes, options.maxBytes ?? log.maxBytes) - log.bytes + before;
    let size = problemBytes(entry);
    if (size > room) {
      // Keep counting when there is no room for larger recent contexts.
      entry.contexts = existing.contexts;
      size = problemBytes(entry);
    }
    if (size > room) {
      log.refused += delta.count;
      return "refused";
    }
    log.entries.set(id, entry);
    log.entryBytes.set(id, size);
    log.bytes += size - before;
    return "merged";
  }
  const entry: ProblemEntry = {
    ...delta,
    id,
    contexts: contexts
      .map((context) => relativeContext(context, delta.message))
      .slice(-PROBLEM_CONTEXTS_KEPT),
  };
  const size = problemBytes(entry);
  if (log.bytes + size > Math.min(log.maxBytes, options.maxBytes ?? log.maxBytes)) {
    log.refused += delta.count;
    return "refused";
  }
  log.entries.set(id, entry);
  log.entryBytes.set(id, size);
  log.bytes += size;
  return "added";
}

interface AbsoluteContext {
  at: string;
  message: string;
  fields: Record<string, string>;
}

function toContext(input: { context: ProblemContext; contextMessage: string }): AbsoluteContext {
  return { at: input.context.at, message: input.contextMessage, fields: input.context.fields };
}

function relativeContext(context: AbsoluteContext, entryMessage: string): ProblemContext {
  return {
    at: context.at,
    ...(context.message === entryMessage ? {} : { message: context.message }),
    fields: context.fields,
  };
}

function problemBytes(entry: ProblemEntry): number {
  // Include the array separator; reserve count growth so full logs can keep counting.
  return (
    new TextEncoder().encode(JSON.stringify(entry)).length + 1 + 32 - String(entry.count).length
  );
}

export function deleteProblems(log: ProblemLog, ids: readonly string[]): string[] {
  const deleted: string[] = [];
  for (const id of ids) {
    if (!log.entries.delete(id)) continue;
    log.bytes -= log.entryBytes.get(id) ?? 0;
    log.entryBytes.delete(id);
    deleted.push(id);
  }
  return deleted;
}

/** How long after it last happened an entry is kept. A recurring problem keeps renewing itself. */
export const PROBLEM_WARN_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
export const PROBLEM_ERROR_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * Drops the entries whose last occurrence is older than their level keeps: a warning that stopped
 * a week ago, an error that stopped a month ago. What still recurs stays, whatever its age.
 */
export function expireProblems(log: ProblemLog, now: Date): string[] {
  const expired: string[] = [];
  for (const entry of log.entries.values()) {
    const keep = entry.level === "error" ? PROBLEM_ERROR_RETENTION_MS : PROBLEM_WARN_RETENTION_MS;
    // An unreadable time is not proof of age: keep the entry.
    if (Date.parse(entry.lastSeenAt) < now.getTime() - keep) expired.push(entry.id);
  }
  return deleteProblems(log, expired);
}

export function clearProblems(log: ProblemLog): void {
  log.entries.clear();
  log.entryBytes.clear();
  log.bytes = 0;
  log.refused = 0;
}

export function listProblems(log: ProblemLog): ProblemEntry[] {
  return [...log.entries.values()].sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt));
}

export function toProblemLogFile(log: ProblemLog): ProblemLogFile {
  return { version: 1, entries: [...log.entries.values()], refused: log.refused };
}

/** Plain text for pasting into an agent or an issue. */
export function formatProblemAsText(entry: ProblemEntry): string {
  const lines = [
    `[${entry.level}] ${entry.source}: ${entry.message}`,
    `Seen ${entry.count} ${entry.count === 1 ? "time" : "times"}, first ${entry.firstSeenAt}, last ${entry.lastSeenAt}`,
  ];
  if (entry.stack) lines.push("Stack:", entry.stack);
  for (const context of entry.contexts.toReversed()) {
    const fields = Object.entries(context.fields).map(([key, value]) => `${key}=${value}`);
    const message = context.message ? ` ${context.message}` : "";
    lines.push(`At ${context.at}:${message}${fields.length ? ` ${fields.join(" ")}` : ""}`);
  }
  return lines.join("\n");
}
