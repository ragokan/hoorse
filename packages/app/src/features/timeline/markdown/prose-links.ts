// Prose link recognition for replies (components/markdown/source.ts linkMetadata's `text` pattern):
// bare URLs the engine does not autolink (single-label or bracketed hosts), plain-text file paths and
// file names, `ses_` session mentions naming known sessions, and hinted `$skill` mentions. NSH's
// TextView autolinks ordinary https:// and www. literals itself; this pattern, applied to the parsed
// document's text (file-links.ts linkInlineCode), covers what it leaves. Ported patterns keep the
// syntax JavaScript, ICU and java.util.regex share (lookbehinds are single characters).
import { ASSISTANT_FILE_EXTENSIONS } from "./file-links";

// CJK, fullwidth and typographic punctuation ends bare URLs and prose paths; CJK letters do not.
const PUNCTUATION_BOUNDARY_RANGES: readonly (readonly [number, number])[] = [
  [0x2018, 0x2019],
  [0x201c, 0x201d],
  [0x2026, 0x2026],
  [0x3000, 0x3003],
  [0x3008, 0x3011],
  [0x3014, 0x301f],
  [0xff01, 0xff0f],
  [0xff1a, 0xff20],
  [0xff3b, 0xff40],
  [0xff5b, 0xff65],
];

function formatCharacterRanges(ranges: readonly (readonly [number, number])[]): string {
  const escape = (codePoint: number) =>
    `\\u${codePoint.toString(16).toUpperCase().padStart(4, "0")}`;
  return ranges
    .map(([start, end]) => (start === end ? escape(start) : `${escape(start)}-${escape(end)}`))
    .join("");
}

/** The parts of `from`..`to` that no excluded range covers. */
function subtractCharacterRanges(
  from: number,
  to: number,
  excluded: readonly (readonly [number, number])[],
): [number, number][] {
  const kept: [number, number][] = [];
  let next = from;
  for (const [start, end] of excluded) {
    if (start > next) kept.push([next, start - 1]);
    next = end + 1;
  }
  if (next <= to) kept.push([next, to]);
  return kept;
}

const URL_BOUNDARY = formatCharacterRanges(PUNCTUATION_BOUNDARY_RANGES);
// Non-ASCII characters a path can contain: everything from U+0080 except boundary punctuation.
const PATH_NON_ASCII = formatCharacterRanges(
  subtractCharacterRanges(0x80, 0xffff, PUNCTUATION_BOUNDARY_RANGES),
);

const PATH_CHARACTER = String.raw`[a-zA-Z0-9${PATH_NON_ASCII}_@.%+-]`;
const PATH_LETTER = String.raw`[a-zA-Z]`;
const PATH_SEGMENT = String.raw`${PATH_CHARACTER}*[a-zA-Z0-9${PATH_NON_ASCII}_@%+-]`;
const LINE_SUFFIX = String.raw`(?::\d+(?::\d+)?(?:-\d+(?::\d+)?)?)?`;
const FILE_EXTENSIONS = [...ASSISTANT_FILE_EXTENSIONS]
  .map((extension) => extension.replace(/[a-z]/g, (letter) => `[${letter}${letter.toUpperCase()}]`))
  .join("|");
const PATH_PREFIX = String.raw`(?:[A-Za-z]:[\\/]|\.{0,2}\/|~\/)`;
const HAS_PATH_LETTER = String.raw`(?=${PATH_CHARACTER}*(?:[\\/]${PATH_CHARACTER}*)*${PATH_LETTER})`;
const SEPARATED_PATH = String.raw`${PATH_SEGMENT}(?:[\\/]${PATH_SEGMENT})+`;
const FILE_NAME = String.raw`${PATH_SEGMENT}\.(?:${FILE_EXTENSIONS})`;
// Bare prose paths need a known extension, a line suffix, or at least two separators.
const PROSE_PATH = String.raw`(?:${PATH_PREFIX}${HAS_PATH_LETTER}${SEPARATED_PATH}|${HAS_PATH_LETTER}(?:${PATH_SEGMENT}(?:[\\/]${PATH_SEGMENT})*[\\/]${FILE_NAME}|${PATH_SEGMENT}(?:[\\/]${PATH_SEGMENT}){2,}|${SEPARATED_PATH}(?=:)))`;

function createFilePattern(path: string): RegExp {
  // The native adapter mistakes a literal + in lookbehind for a quantifier; use its hex escape.
  return new RegExp(
    String.raw`(?:${BARE_URL}|(?<![a-zA-Z0-9${PATH_NON_ASCII}_@.%\x2b~:/\\-])(?:${path}|${FILE_NAME})${LINE_SUFFIX}(?![a-zA-Z0-9${PATH_NON_ASCII}_@%+:/\\-]|\.${PATH_CHARACTER}))`,
    "g",
  );
}

// Matches bare URLs the engine does not autolink, like single-label or bracketed hosts.
// Quotes and unbalanced closing parentheses end the URL. Trailing sentence punctuation stays outside.
const URL_CHARACTER = String.raw`[^\s<>()"'\x60${URL_BOUNDARY}]`;
const URL_GROUP = String.raw`\(${URL_CHARACTER}*\)`;
const BARE_URL = String.raw`https?://(?:${URL_CHARACTER}|${URL_GROUP})*(?:[^\s<>()"'\x60.,;:!?${URL_BOUNDARY}]|${URL_GROUP})`;

/** The text recognition for prose paths and extended bare URLs (source.ts FILE_PATTERN). */
export const PROSE_FILE_PATTERN = createFilePattern(PROSE_PATH);

/** session-mentions.ts: complete generated IDs, not path components, handles, prefixes or fragments. */
export function sessionMentionPattern(ids: ReadonlySet<string>): string | null {
  const known = [...ids].filter((id) => /^ses_[A-Za-z0-9]{26}$/.test(id));
  return known.length
    ? String.raw`(?<![\w/:@-])(?:@session:)?(?:${known.join("|")})(?![\w/-])`
    : null;
}

const EXTENSION_FILE = new RegExp(
  String.raw`(?<![\w.@%+-])[\w.@%+-]+\.(?:${FILE_EXTENSIONS})(?::\d+(?::\d+)?(?:-\d+(?::\d+)?)?)?(?![\w.@%+-]|\.\w)`,
);

/**
 * Whether the text may hold a prose link worth parsing for: a session id, a web address, a file
 * name, or a path shape. Over-triggering only costs the parse; the pattern itself decides.
 */
export function mayHaveProseLinks(source: string): boolean {
  if (source.includes("ses_") || source.includes("@session:")) return true;
  if (/https?:\/\//i.test(source)) return true;
  if (EXTENSION_FILE.test(source)) return true;
  if (!source.includes("/")) return false;
  if (/(?:^|[\s(\[{*>"'\x60])(?:\.{0,2}\/|~\/|[A-Za-z]:[\\/])(?=[\w.@%+\u0080-\uffff-])/.test(source)) return true;
  return /(?<![\w.@%+\\/-])[\w.@%+-]+(?:[/\\][\w.@%+-]+){2,}/.test(source);
}

/**
 * The combined `text` recognition pattern (source.ts linkMetadata): prose paths and extended bare
 * URLs, then known session mentions, then hinted skill mentions. Null when none of them is named.
 */
export function proseTextPattern(
  sessionIDs: ReadonlySet<string>,
  skillPattern: string | null,
): string {
  const sessions = sessionMentionPattern(sessionIDs);
  const extra = [sessions, skillPattern].filter(Boolean);
  return extra.length ? `(?:${[PROSE_FILE_PATTERN.source, ...extra].join("|")})` : PROSE_FILE_PATTERN.source;
}