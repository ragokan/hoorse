// Single-tilde strikethrough for the display path. The source renderer (MD4C, subscripts off) strikes
// a `~…~` pair, but NSH 0.9 TextView strikes only `~~…~~`, so the display source doubles a pair
// MD4C would strike, when TextView's own `~~` handling then reproduces MD4C's result. The
// copy-as-HTML path (html.ts) is untouched: it keeps single tildes literal, as the source's
// `gfmStrikethrough({ singleTilde: false })` does.
//
// Pairing follows MD4C as shipped in react-native-enriched-markdown (md4c.c, subscripts off — see
// scripts/md4c-tilde-oracle.ts for the version and flags): a tilde run of length 1 or 2 can open
// when the character before it is the start, whitespace or punctuation, and can close when the
// character after it is the end, whitespace or punctuation (md4c.c:3642-3648). Neighbours are
// read as codepoints (MD4C decodes UTF-8, md4c.c:978-985), never UTF-16 units: an astral emoji
// is one punctuation neighbour, not two lone surrogates. MD4C whitespace is exact, not JS \s:
// ASCII space/tab/VT/FF (md4c.c:349) plus the Zs map (md4c.c:614-618) — U+2028, U+2029 and
// U+FEFF are not MD4C whitespace, while U+00A0 is. A \n/\r neighbour (or the string edge) is a
// line boundary, which MD4C's line-beg/end guards count like whitespace the same way. MD4C
// punctuation is its PUNCT_MAP (md4c.c:635, the P/S categories in MD4C's Unicode version),
// ported in full below: it differs from this runtime's \p{P}\p{S} (e.g. U+1F7F1-U+1F7FF are
// MD4C punctuation, an astral digit such as U+1D7CF is not in either). Length-1 and length-2
// runs pair only within their own stack (md4c.c:2833), most recent opener first, and resolving a
// pair disables pending openers inside it (`md_analyze_tilde`, md4c.c:4258-4279). Runs are
// considered only inside one lezer inline block
// (paragraph, heading, list-item paragraph, table cell, or a link's label — scopes MD4C likewise
// analyzes separately), never across blocks.
//
// A single-tilde pair is doubled only when all of these hold, else it stays as written:
// - TextView will strike the doubled delimiters: both must flank the CommonMark way (an opener
//   not followed by whitespace, a closer not preceded by whitespace, punctuation neighbours
//   needing whitespace/punctuation/a line edge on the other side). TextView's own flanking
//   classes are separate from MD4C's and are verified against TextView.parse: whitespace is
//   Unicode White_Space (U+0009-U+000D, U+0020, U+0085, U+00A0, U+1680, U+2000-U+200A, U+2028,
//   U+2029, U+202F, U+205F, U+3000 — so U+FEFF does not count, unlike JS \s, and U+0085 does),
//   punctuation is \p{P}\p{S} on the decoded codepoint neighbour (U+1F600 counts, U+1D7CF,
//   U+200B, U+200D and combining marks do not). TextView refuses the whitespace-edged pairs
//   MD4C allows (`~ a~`, `a ~ b ~ c`), so those stay literal too.
// - No unmatched tilde run of length other than 1 lies inside the pair. An unmatched single
//   tilde inside is escaped in the doubled form (\~), so it stays visible inside the strike
//   exactly as MD4C leaves it (`~a~b~c~` strikes `a~b~c`); a double or longer unmatched run
//   would be swallowed or misread, so such a pair stays as written.
// Escaped tildes, code (spans, fenced, indented), link destinations, titles and reference labels,
// angle autolinks and bare URLs, footnote-shaped labels (`[^…]`, which MD4C separates), and image
// alt text are never touched (the literal ranges a lezer parse finds, as html.ts
// `asMicromarkReads` finds them, plus Image and footnote-shaped links). Bare URLs are left whole
// on purpose although MD4C's permissive autolinks truncate a URL at its first tilde and strike
// inside it: TextView autolinks the whole URL either way, an existing difference from MD4C that
// this transform does not widen. The oracle test (tilde-oracle.test.ts) lists every remaining
// difference from MD4C with its reason.
import { parser as commonMark, Autolink, Table } from "@lezer/markdown";
import { WITHOUT_HTML } from "./html";

const SYNTAX = commonMark.configure([Autolink, Table, WITHOUT_HTML]);
// As html.ts, plus LinkLabel (a reference label is not displayed text), Image (alt text stays as
// written), and footnote-shaped links below.
const LITERAL_NODES = new Set([
  "InlineCode",
  "FencedCode",
  "CodeBlock",
  "URL",
  "LinkTitle",
  "AngleAutolink",
  "LinkLabel",
  "Image",
]);
/** Inline blocks MD4C analyzes separately: runs pair only within the innermost of these. */
function isScope(name: string): boolean {
  return (
    name === "Paragraph" ||
    name === "TableCell" ||
    name === "Link" ||
    name.startsWith("ATXHeading") ||
    name.startsWith("SetextHeading")
  );
}
// MD4C's punctuation map, transcribed from md4c.c's PUNCT_MAP (md4c.c:635-655: the P and S
// categories in MD4C's Unicode version) as flat [min, max] codepoint pairs. It is not this
// runtime's \p{P}\p{S}: checked over every codepoint, the JS classes are a subset, missing
// 147 MD4C punctuation codepoints (musical symbols U+1D1EB-U+1D27F, U+1F7F1-U+1F7FF, newer
// emoji such as U+1FAF9-U+1FAFA, U+20C2-U+20C4), so the map is ported instead of approximated.
const MD_PUNCT_RANGES: readonly number[] = [
  0x0021, 0x002f, 0x003a, 0x0040, 0x005b, 0x0060, 0x007b, 0x007e, 0x00a1, 0x00a9, 0x00ab, 0x00ac, 0x00ae, 0x00b1, 0x00b4, 0x00b4,
  0x00b6, 0x00b8, 0x00bb, 0x00bb, 0x00bf, 0x00bf, 0x00d7, 0x00d7, 0x00f7, 0x00f7, 0x02c2, 0x02c5, 0x02d2, 0x02df, 0x02e5, 0x02eb,
  0x02ed, 0x02ed, 0x02ef, 0x02ff, 0x0375, 0x0375, 0x037e, 0x037e, 0x0384, 0x0385, 0x0387, 0x0387, 0x03f6, 0x03f6, 0x0482, 0x0482,
  0x055a, 0x055f, 0x0589, 0x058a, 0x058d, 0x058f, 0x05be, 0x05be, 0x05c0, 0x05c0, 0x05c3, 0x05c3, 0x05c6, 0x05c6, 0x05f3, 0x05f4,
  0x0606, 0x060f, 0x061b, 0x061b, 0x061d, 0x061f, 0x066a, 0x066d, 0x06d4, 0x06d4, 0x06de, 0x06de, 0x06e9, 0x06e9, 0x06fd, 0x06fe,
  0x0700, 0x070d, 0x07f6, 0x07f9, 0x07fe, 0x07ff, 0x0830, 0x083e, 0x085e, 0x085e, 0x0888, 0x0888, 0x0964, 0x0965, 0x0970, 0x0970,
  0x09f2, 0x09f3, 0x09fa, 0x09fb, 0x09fd, 0x09fd, 0x0a76, 0x0a76, 0x0af0, 0x0af1, 0x0b70, 0x0b70, 0x0bf3, 0x0bfa, 0x0c77, 0x0c77,
  0x0c7f, 0x0c7f, 0x0c84, 0x0c84, 0x0d4f, 0x0d4f, 0x0d79, 0x0d79, 0x0df4, 0x0df4, 0x0e3f, 0x0e3f, 0x0e4f, 0x0e4f, 0x0e5a, 0x0e5b,
  0x0f01, 0x0f17, 0x0f1a, 0x0f1f, 0x0f34, 0x0f34, 0x0f36, 0x0f36, 0x0f38, 0x0f38, 0x0f3a, 0x0f3d, 0x0f85, 0x0f85, 0x0fbe, 0x0fc5,
  0x0fc7, 0x0fcc, 0x0fce, 0x0fda, 0x104a, 0x104f, 0x109e, 0x109f, 0x10fb, 0x10fb, 0x1360, 0x1368, 0x1390, 0x1399, 0x1400, 0x1400,
  0x166d, 0x166e, 0x169b, 0x169c, 0x16eb, 0x16ed, 0x1735, 0x1736, 0x17d4, 0x17d6, 0x17d8, 0x17db, 0x1800, 0x180a, 0x1940, 0x1940,
  0x1944, 0x1945, 0x19de, 0x19ff, 0x1a1e, 0x1a1f, 0x1aa0, 0x1aa6, 0x1aa8, 0x1aad, 0x1b4e, 0x1b4f, 0x1b5a, 0x1b6a, 0x1b74, 0x1b7f,
  0x1bfc, 0x1bff, 0x1c3b, 0x1c3f, 0x1c7e, 0x1c7f, 0x1cc0, 0x1cc7, 0x1cd3, 0x1cd3, 0x1fbd, 0x1fbd, 0x1fbf, 0x1fc1, 0x1fcd, 0x1fcf,
  0x1fdd, 0x1fdf, 0x1fed, 0x1fef, 0x1ffd, 0x1ffe, 0x2010, 0x2027, 0x2030, 0x205e, 0x207a, 0x207e, 0x208a, 0x208e, 0x20a0, 0x20c4,
  0x2100, 0x2101, 0x2103, 0x2106, 0x2108, 0x2109, 0x2114, 0x2114, 0x2116, 0x2118, 0x211e, 0x2123, 0x2125, 0x2125, 0x2127, 0x2127,
  0x2129, 0x2129, 0x212e, 0x212e, 0x213a, 0x213b, 0x2140, 0x2144, 0x214a, 0x214d, 0x214f, 0x214f, 0x218a, 0x218b, 0x2190, 0x2429,
  0x2440, 0x244a, 0x249c, 0x24e9, 0x2500, 0x2775, 0x2794, 0x2b73, 0x2b76, 0x2bff, 0x2ce5, 0x2cea, 0x2cf9, 0x2cfc, 0x2cfe, 0x2cff,
  0x2d70, 0x2d70, 0x2e00, 0x2e2e, 0x2e30, 0x2e5d, 0x2e60, 0x2e63, 0x2e80, 0x2e99, 0x2e9b, 0x2ef3, 0x2f00, 0x2fd5, 0x2ff0, 0x2fff,
  0x3001, 0x3004, 0x3008, 0x3020, 0x3030, 0x3030, 0x3036, 0x3037, 0x303d, 0x303f, 0x309b, 0x309c, 0x30a0, 0x30a0, 0x30fb, 0x30fb,
  0x3190, 0x3191, 0x3196, 0x319f, 0x31c0, 0x31e5, 0x31ef, 0x31ef, 0x3200, 0x321e, 0x322a, 0x3247, 0x3250, 0x3250, 0x3260, 0x327f,
  0x328a, 0x32b0, 0x32c0, 0x33ff, 0x4dc0, 0x4dff, 0xa490, 0xa4c6, 0xa4fe, 0xa4ff, 0xa60d, 0xa60f, 0xa673, 0xa673, 0xa67e, 0xa67e,
  0xa6f2, 0xa6f7, 0xa700, 0xa716, 0xa720, 0xa721, 0xa789, 0xa78a, 0xa828, 0xa82b, 0xa836, 0xa839, 0xa874, 0xa877, 0xa8ce, 0xa8cf,
  0xa8f8, 0xa8fa, 0xa8fc, 0xa8fc, 0xa92e, 0xa92f, 0xa95f, 0xa95f, 0xa9c1, 0xa9cd, 0xa9de, 0xa9df, 0xaa5c, 0xaa5f, 0xaa77, 0xaa79,
  0xaade, 0xaadf, 0xaaf0, 0xaaf1, 0xab5b, 0xab5b, 0xab6a, 0xab6b, 0xabeb, 0xabeb, 0xfb29, 0xfb29, 0xfbb2, 0xfbd2, 0xfd3e, 0xfd4f,
  0xfd90, 0xfd91, 0xfdc8, 0xfdcf, 0xfdfc, 0xfdff, 0xfe10, 0xfe19, 0xfe30, 0xfe52, 0xfe54, 0xfe66, 0xfe68, 0xfe6b, 0xff01, 0xff0f,
  0xff1a, 0xff20, 0xff3b, 0xff40, 0xff5b, 0xff65, 0xffe0, 0xffe6, 0xffe8, 0xffee, 0xfffc, 0xfffd, 0x10100, 0x10102, 0x10137, 0x1013f,
  0x10179, 0x10189, 0x1018c, 0x1018e, 0x10190, 0x1019c, 0x101a0, 0x101a0, 0x101d0, 0x101fc, 0x1039f, 0x1039f, 0x103d0, 0x103d0, 0x1056f, 0x1056f,
  0x10857, 0x10857, 0x10877, 0x10878, 0x1091f, 0x1091f, 0x1093f, 0x1093f, 0x10a50, 0x10a58, 0x10a7f, 0x10a7f, 0x10ac8, 0x10ac8, 0x10af0, 0x10af6,
  0x10b39, 0x10b3f, 0x10b99, 0x10b9c, 0x10d6e, 0x10d6e, 0x10d8e, 0x10d8f, 0x10ead, 0x10ead, 0x10ec9, 0x10eca, 0x10ed0, 0x10ed8, 0x10f55, 0x10f59,
  0x10f86, 0x10f89, 0x11047, 0x1104d, 0x110bb, 0x110bc, 0x110be, 0x110c1, 0x11140, 0x11143, 0x11174, 0x11175, 0x111c5, 0x111c8, 0x111cd, 0x111cd,
  0x111db, 0x111db, 0x111dd, 0x111df, 0x11238, 0x1123d, 0x112a9, 0x112a9, 0x113d4, 0x113d5, 0x113d7, 0x113d8, 0x1144b, 0x1144f, 0x1145a, 0x1145b,
  0x1145d, 0x1145d, 0x114c6, 0x114c6, 0x115c1, 0x115d7, 0x11641, 0x11643, 0x11660, 0x1166c, 0x116b9, 0x116b9, 0x1173c, 0x1173f, 0x1183b, 0x1183b,
  0x11944, 0x11946, 0x119e2, 0x119e2, 0x11a3f, 0x11a46, 0x11a9a, 0x11a9c, 0x11a9e, 0x11aa2, 0x11b00, 0x11b09, 0x11be1, 0x11be1, 0x11c41, 0x11c45,
  0x11c70, 0x11c71, 0x11ef7, 0x11ef8, 0x11f43, 0x11f4f, 0x11fd5, 0x11ff1, 0x11fff, 0x11fff, 0x12470, 0x12474, 0x12ff1, 0x12ff2, 0x16a6e, 0x16a6f,
  0x16af5, 0x16af5, 0x16b37, 0x16b3f, 0x16b44, 0x16b45, 0x16d6d, 0x16d6f, 0x16e97, 0x16e9a, 0x16fe2, 0x16fe2, 0x1bc9c, 0x1bc9c, 0x1bc9f, 0x1bc9f,
  0x1cc00, 0x1ccef, 0x1ccfa, 0x1ccfc, 0x1cd00, 0x1ceb3, 0x1ceba, 0x1ced0, 0x1ced2, 0x1ced4, 0x1cedd, 0x1cefd, 0x1cf50, 0x1cfc3, 0x1d000, 0x1d0f5,
  0x1d100, 0x1d126, 0x1d129, 0x1d164, 0x1d16a, 0x1d16c, 0x1d183, 0x1d184, 0x1d18c, 0x1d1a9, 0x1d1ae, 0x1d241, 0x1d245, 0x1d245, 0x1d253, 0x1d25a,
  0x1d25d, 0x1d25e, 0x1d260, 0x1d27f, 0x1d300, 0x1d356, 0x1d6c1, 0x1d6c1, 0x1d6db, 0x1d6db, 0x1d6fb, 0x1d6fb, 0x1d715, 0x1d715, 0x1d735, 0x1d735,
  0x1d74f, 0x1d74f, 0x1d76f, 0x1d76f, 0x1d789, 0x1d789, 0x1d7a9, 0x1d7a9, 0x1d7c3, 0x1d7c3, 0x1d800, 0x1d9ff, 0x1da37, 0x1da3a, 0x1da6d, 0x1da74,
  0x1da76, 0x1da83, 0x1da85, 0x1da8b, 0x1db00, 0x1db1c, 0x1e14f, 0x1e14f, 0x1e2ff, 0x1e2ff, 0x1e5ff, 0x1e5ff, 0x1e95e, 0x1e95f, 0x1ecac, 0x1ecac,
  0x1ecb0, 0x1ecb0, 0x1ed2e, 0x1ed2e, 0x1eef0, 0x1eef1, 0x1f000, 0x1f02b, 0x1f030, 0x1f093, 0x1f0a0, 0x1f0ae, 0x1f0b1, 0x1f0bf, 0x1f0c1, 0x1f0cf,
  0x1f0d1, 0x1f0f5, 0x1f10d, 0x1f1ae, 0x1f1e6, 0x1f202, 0x1f210, 0x1f23b, 0x1f240, 0x1f248, 0x1f250, 0x1f251, 0x1f260, 0x1f265, 0x1f300, 0x1f6d9,
  0x1f6dc, 0x1f6ec, 0x1f6f0, 0x1f6fc, 0x1f700, 0x1f7db, 0x1f7e0, 0x1f7eb, 0x1f7f0, 0x1f80b, 0x1f810, 0x1f847, 0x1f850, 0x1f859, 0x1f860, 0x1f887,
  0x1f890, 0x1f8ad, 0x1f8b0, 0x1f8bb, 0x1f8c0, 0x1f8c1, 0x1f8d0, 0x1f8d8, 0x1f900, 0x1fa57, 0x1fa60, 0x1fa6d, 0x1fa70, 0x1fa7c, 0x1fa80, 0x1fac6,
  0x1fac8, 0x1fac8, 0x1facc, 0x1fadd, 0x1fadf, 0x1faeb, 0x1faef, 0x1fafa, 0x1fb00, 0x1fb92, 0x1fb94, 0x1fbef, 0x1fbfa, 0x1fbfa,
];
/** Binary search in MD_PUNCT_RANGES (sorted, non-overlapping min/max pairs). */
function isMdPunctuationCodepoint(cp: number): boolean {
  let lo = 0;
  let hi = MD_PUNCT_RANGES.length / 2 - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const min = MD_PUNCT_RANGES[mid * 2]!;
    const max = MD_PUNCT_RANGES[mid * 2 + 1]!;
    if (cp < min) hi = mid - 1;
    else if (cp > max) lo = mid + 1;
    else return true;
  }
  return false;
}
/** TextView flanking punctuation: \p{P}\p{S} on the decoded codepoint (see the header). */
const TV_PUNCTUATION = /[\p{P}\p{S}]/u;
/** TextView flanking whitespace: the Unicode White_Space property (see the header). */
const TV_WHITESPACE = /[\t\n\v\f\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]/u;

interface TildeRun {
  at: number;
  end: number;
  len: number;
  scope: number;
  /** MD4C: preceded by the start, whitespace or punctuation. */
  mdCanOpen: boolean;
  /** MD4C: followed by the end, whitespace or punctuation. */
  mdCanClose: boolean;
  /** CommonMark left-flanking, as TextView requires of a `~~` opener. */
  tvCanOpen: boolean;
  /** CommonMark right-flanking, as TextView requires of a `~~` closer. */
  tvCanClose: boolean;
}

/** The codepoint ending just before `at`, as a string (stepping back over a surrogate pair). */
function codePointBefore(markdown: string, at: number): string | undefined {
  if (at <= 0) return undefined;
  let start = at - 1;
  const unit = markdown.charCodeAt(start);
  if (unit >= 0xdc00 && unit <= 0xdfff && start > 0) {
    const high = markdown.charCodeAt(start - 1);
    if (high >= 0xd800 && high <= 0xdbff) start -= 1;
  }
  return markdown.slice(start, at);
}
/** The codepoint starting at `at`, as a string (a surrogate pair counts once). */
function codePointAfter(markdown: string, at: number): string | undefined {
  if (at >= markdown.length) return undefined;
  const cp = markdown.codePointAt(at);
  return cp === undefined ? undefined : String.fromCodePoint(cp);
}
/**
 * MD4C whitespace or a line edge, for a neighbour codepoint string: the string edge and a
 * \n/\r neighbour are line boundaries (MD4C's line-beg/end guards), otherwise exactly
 * MD4C's set — ASCII space/tab/VT/FF plus the Zs map (see the header). U+2028, U+2029 and
 * U+FEFF therefore do not count, where JS \s wrongly counted them.
 */
function isMdWhitespaceOrLineEdge(neighbour: string | undefined): boolean {
  if (neighbour === undefined) return true;
  const cp = neighbour.codePointAt(0)!;
  return (
    cp === 0x0a ||
    cp === 0x0d ||
    cp === 0x09 ||
    cp === 0x0b ||
    cp === 0x0c ||
    cp === 0x20 ||
    cp === 0x00a0 ||
    cp === 0x1680 ||
    (cp >= 0x2000 && cp <= 0x200a) ||
    cp === 0x202f ||
    cp === 0x205f ||
    cp === 0x3000
  );
}
function isMdPunctuation(neighbour: string | undefined): boolean {
  return neighbour !== undefined && isMdPunctuationCodepoint(neighbour.codePointAt(0)!);
}
/** TextView whitespace or a line edge: Unicode White_Space (see the header), not JS \s. */
function isTvWhitespace(neighbour: string | undefined): boolean {
  return neighbour === undefined || TV_WHITESPACE.test(neighbour);
}
/** TextView flanking punctuation on the decoded codepoint (see the header). */
function isTvPunctuation(neighbour: string | undefined): boolean {
  return neighbour !== undefined && TV_PUNCTUATION.test(neighbour);
}

/**
 * Doubles every single-tilde pair MD4C would strike and TextView can reproduce as `~~…~~`,
 * leaving `~~already~~`, escaped, coded, linked-destination, image-alt and footnote-label tildes,
 * bare URLs, and every pair TextView cannot express, as written.
 */
export function doubleSingleTildeStrikethrough(markdown: string): string {
  // Only a lone tilde (no tilde neighbour) can be a single strikethrough delimiter.
  if (!/(?<!~)~(?!~)/.test(markdown)) return markdown;
  const literal: { from: number; to: number; name: string }[] = [];
  const scopes: { from: number; to: number; id: number }[] = [];
  SYNTAX.parse(markdown).iterate({
    enter: (node) => {
      // A footnote-shaped link (`[^…]`): its label is not prose, so its tildes stay as written.
      const footnoteShaped = node.name === "Link" && markdown[node.from + 1] === "^";
      if (LITERAL_NODES.has(node.name) || footnoteShaped) {
        literal.push({ from: node.from, to: node.to, name: node.name });
        return false;
      }
      if (isScope(node.name)) scopes.push({ from: node.from, to: node.to, id: scopes.length });
      return undefined;
    },
  });
  const inLiteral = (at: number) =>
    literal.some(({ from, to, name }) => (at >= from && at < to) || (at === to && name === "URL"));
  const scopeAt = (at: number): number => {
    let best: { from: number; to: number; id: number } | null = null;
    for (const scope of scopes) {
      if (at >= scope.from && at < scope.to && (!best || scope.to - scope.from < best.to - best.from)) best = scope;
    }
    return best?.id ?? -1;
  };
  const escaped = (at: number) => {
    let backslashes = 0;
    for (let index = at - 1; index >= 0 && markdown[index] === "\\"; index -= 1) backslashes += 1;
    return backslashes % 2 === 1;
  };
  const runs: TildeRun[] = [];
  for (let at = 0; at < markdown.length; ) {
    if (markdown[at] !== "~") {
      at += 1;
      continue;
    }
    let end = at + 1;
    while (end < markdown.length && markdown[end] === "~") end += 1;
    if (!inLiteral(at) && !escaped(at)) {
      const before = codePointBefore(markdown, at);
      const after = codePointAfter(markdown, end);
      runs.push({
        at,
        end,
        len: end - at,
        scope: scopeAt(at),
        mdCanOpen: isMdWhitespaceOrLineEdge(before) || isMdPunctuation(before),
        mdCanClose: isMdWhitespaceOrLineEdge(after) || isMdPunctuation(after),
        tvCanOpen:
          !isTvWhitespace(after) && (!isTvPunctuation(after) || isTvWhitespace(before) || isTvPunctuation(before)),
        tvCanClose:
          !isTvWhitespace(before) && (!isTvPunctuation(before) || isTvWhitespace(after) || isTvPunctuation(after)),
      });
    }
    at = end;
  }
  if (!runs.some((run) => run.len === 1)) return markdown;
  // MD4C's pairing, per inline block and per run length, with resolving a pair disabling the
  // pending openers inside it. Only length-1 pairs can be doubled; length-2 pairs are computed
  // because they disable, and are disabled by, single openers.
  const matched = new Set<TildeRun>();
  const pairs: { open: TildeRun; close: TildeRun }[] = [];
  const byScope = new Map<number, TildeRun[]>();
  for (const run of runs) {
    const list = byScope.get(run.scope) ?? [];
    list.push(run);
    byScope.set(run.scope, list);
  }
  for (const scoped of byScope.values()) {
    const stacks: Record<number, TildeRun[]> = { 1: [], 2: [] };
    for (const run of scoped) {
      if (run.len > 2) continue;
      const stack = stacks[run.len]!;
      if (run.mdCanClose && stack.length) {
        const opener = stack.pop()!;
        pairs.push({ open: opener, close: run });
        matched.add(opener);
        matched.add(run);
        // Pending openers inside the resolved pair can no longer close outside it.
        for (const len of [1, 2]) {
          stacks[len] = stacks[len]!.filter((pending) => pending.at <= opener.at || pending.at >= run.at);
        }
      } else if (run.mdCanOpen) {
        stack.push(run);
      }
    }
  }
  const doubled = new Set<number>();
  // Unmatched single tildes inside a doubled pair are escaped (\~) so TextView shows them
  // inside the strike exactly as MD4C leaves them visible; a pair holding any other unmatched
  // run (a double, or a longer run) still stays as written.
  const escapedInner = new Set<number>();
  for (const pair of pairs) {
    if (pair.open.len !== 1) continue;
    if (!pair.open.tvCanOpen || !pair.close.tvCanClose) continue;
    const innerUnmatched = runs.filter(
      (run) => run.at >= pair.open.end && run.end <= pair.close.at && !matched.has(run),
    );
    if (innerUnmatched.some((run) => run.len !== 1)) continue;
    doubled.add(pair.open.at);
    doubled.add(pair.close.at);
    for (const run of innerUnmatched) escapedInner.add(run.at);
  }
  if (!doubled.size) return markdown;
  const insertions: { at: number; text: string }[] = [];
  for (const at of doubled) insertions.push({ at: at + 1, text: "~" });
  for (const at of escapedInner) insertions.push({ at, text: "\\" });
  insertions.sort((a, b) => a.at - b.at);
  let result = "";
  let cursor = 0;
  for (const insertion of insertions) {
    result += markdown.slice(cursor, insertion.at) + insertion.text;
    cursor = insertion.at;
  }
  return result + markdown.slice(cursor);
}