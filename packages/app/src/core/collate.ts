// String ordering that matches V8's ICU `localeCompare` closely enough for the app's sorts.
// The app sorts project names with `localeCompare(b, undefined, { numeric: true, sensitivity: "base" })`,
// model names with `{ sensitivity: "base" }` and ids with a bare `localeCompare`, so this is used instead.
//
// NSH 0.10 has `Intl.Collator` and a `localeCompare` that honours `numeric` and `sensitivity` (0.9 had
// neither), and both are about 10x faster. They are not a drop-in: they order every punctuation and symbol mark
// by code point (`+` before `_`, where ICU puts punctuation before symbols), which the "orders whitespace,
// punctuation, symbols and digits before letters" test pins, and they file `ø ß æ đ ł ð þ` with their base
// letters as ICU does, where this sorts them after `z`. Moving over changes the order of names holding those
// marks or letters (checked on ASCII, filenames and accented Latin: no other difference).
//
// Root-collation approximation: whitespace < punctuation < symbols < digits < letters; letters
// compare by their base form (accents and case ignored at the first level); with `numeric`, runs
// of digits compare as numbers. Ties then compare accents, then case (lowercase first), unless
// `sensitivity` says to stop.

export interface CompareTextOptions {
  numeric?: boolean;
  /** As Intl.Collator's: "base" ignores accents and case, "accent" ignores case, "variant" (default) neither. */
  sensitivity?: "base" | "accent" | "case" | "variant";
}

type Token = { num: string } | { cls: number; code: number };

const MARKS = /\p{M}/u;
const LETTER = /\p{L}/u;
const PUNCT = /\p{P}/u;
const SPACE = /\s/u;

function charClass(char: string): number {
  if (SPACE.test(char)) return 0;
  if (char >= "0" && char <= "9") return 3;
  if (LETTER.test(char)) return 4;
  if (PUNCT.test(char)) return 1;
  return 2;
}

function primary(text: string, numeric: boolean): Token[] {
  const tokens: Token[] = [];
  const chars = Array.from(text.normalize("NFD").toLowerCase()).filter((char) => !MARKS.test(char));
  for (let index = 0; index < chars.length; index++) {
    const char = chars[index]!;
    if (numeric && char >= "0" && char <= "9") {
      let run = char;
      while (index + 1 < chars.length && chars[index + 1]! >= "0" && chars[index + 1]! <= "9") run += chars[++index]!;
      tokens.push({ num: run.replace(/^0+(?=\d)/, "") });
      continue;
    }
    tokens.push({ cls: charClass(char), code: char.codePointAt(0)! });
  }
  return tokens;
}

function compareTokens(a: Token, b: Token): number {
  const aNum = "num" in a;
  const bNum = "num" in b;
  if (aNum && bNum) return a.num.length - b.num.length || (a.num < b.num ? -1 : a.num > b.num ? 1 : 0);
  const aClass = aNum ? 3 : a.cls;
  const bClass = bNum ? 3 : b.cls;
  if (aClass !== bClass) return aClass - bClass;
  // A number against a single digit char cannot happen with one `numeric` setting; keep it total.
  if (aNum || bNum) return aNum ? 1 : -1;
  return (a as { code: number }).code - (b as { code: number }).code;
}

const sign = (value: number) => (value < 0 ? -1 : value > 0 ? 1 : 0);

/** `a.localeCompare(b, undefined, options)` as V8 orders it (see above). Returns -1, 0 or 1. */
export function compareText(a: string, b: string, options: CompareTextOptions = {}): number {
  if (a === b) return 0;
  const numeric = options.numeric ?? false;
  const sensitivity = options.sensitivity ?? "variant";
  const left = primary(a, numeric);
  const right = primary(b, numeric);
  for (let index = 0; index < Math.min(left.length, right.length); index++) {
    const order = compareTokens(left[index]!, right[index]!);
    if (order) return sign(order);
  }
  if (left.length !== right.length) return sign(left.length - right.length);
  if (sensitivity === "base") return 0;
  if (sensitivity === "accent" || sensitivity === "variant") {
    const accentA = a.normalize("NFD").toLowerCase();
    const accentB = b.normalize("NFD").toLowerCase();
    if (accentA !== accentB) return accentA < accentB ? -1 : 1;
    if (sensitivity === "accent") return 0;
  }
  // Case: at the first letter that differs only in case, lowercase comes first.
  const charsA = Array.from(a.normalize("NFD"));
  const charsB = Array.from(b.normalize("NFD"));
  for (let index = 0; index < Math.min(charsA.length, charsB.length); index++) {
    const x = charsA[index]!;
    const y = charsB[index]!;
    if (x === y) continue;
    if (x.toLowerCase() === y.toLowerCase()) return x === x.toLowerCase() ? -1 : 1;
  }
  return a < b ? -1 : a > b ? 1 : 0;
}