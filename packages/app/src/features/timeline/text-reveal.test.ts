// NSH's TextView streaming repair holds back a fence's opening line and the start of its closer,
// so streaming text no longer needs Hoorse's own partial-closing-fence holdback: for every
// partial-fence prefix, the streaming parse of the raw text reads exactly like the parse of
// the text the old JS holdback produced. The old logic is kept here as the oracle.
//   nsh test src/features/timeline/text-reveal.test.ts
import { describe, expect, test } from "nsh/test";
import { TextView } from "nsh/base";
import { FallbackSegmenter } from "../../core/intl";
import { clampToSafeRevealBoundary, visibleRevealedText } from "./text-reveal";

const FENCE_LINE = /^[ \t>\-+*.)0-9]*?(`{3,}|~{3,})(.*)$/;
function withheld(text: string): string {
  const lastBreak = text.lastIndexOf("\n");
  const lastLine = text.slice(lastBreak + 1);
  const run = lastLine.match(/^[ \t>\-+*.)0-9]*?(`+|~+)$/);
  if (!run) return text;
  let open: { marker: string; length: number } | null = null;
  for (const line of text.slice(0, lastBreak + 1).split("\n")) {
    const fence = line.match(FENCE_LINE);
    if (!fence) continue;
    const marker = fence[1]![0]!;
    const length = fence[1]!.length;
    if (!open) {
      if (marker === "`" && fence[2]!.includes("`")) continue;
      open = { marker, length };
    } else if (marker === open.marker && length >= open.length && !fence[2]!.trim()) open = null;
  }
  if (!open) return text;
  const marker = run[1]![0]!;
  return marker === open.marker && run[1]!.length < open.length
    ? text.slice(0, lastBreak + 1)
    : text;
}

const STREAMING = {
  math: false,
  alerts: true,
  html: false,
  preserveLineBreaks: true,
  streaming: true,
} as const;
const plain = (text: string) => TextView.plainText(TextView.parse(text, STREAMING));

const SAMPLES = [
  "```ts\nconst x = 1;\n``",
  "```ts\nconst x = 1;\n`",
  "~~~ts\ncode\n~~",
  "para\n\n```\ncode\n``",
  "```ts\ncode\n```\n\nafter",
  "```ts\ncode\n````",
  "before\n\n````ts\nlong fence\n```",
  "- item\n\n```py\nx = 2\n``",
  "> quote\n\n```\ncode\n~",
];

describe("streaming repair covers the fence holdback", () => {
  for (const sample of SAMPLES) {
    test(`partial closer: ${JSON.stringify(sample.slice(-24))}`, () => {
      expect(plain(sample)).toBe(plain(withheld(sample)));
    });
  }
});
describe("grapheme-safe reveal boundaries", () => {
  const segmenter = new FallbackSegmenter(undefined, { granularity: "grapheme" });
  const boundaryOf = (text: string, index: number) => {
    if (index <= 0) return 0;
    if (index >= text.length) return text.length;
    return segmenter.segment(text).containing(index)?.index ?? 0;
  };
  const samples = [
    "plain ascii text",
    "accented e\u0301 and e\u0301\u0323",
    "👩‍👩‍👧‍👦 family 👍🏽 flag 🇹🇷🇬🇧🇺🇸",
    "🇹🇷🇬🇧🇺🇸🇯🇵🇺🇸",
    "\r\nwindows\r\nline",
    "한국어 조합 각 ᄀᄀ ᅡᆨ ᅡᅡ",
    "\u1112\u1161\u11ab \u1100\u1161\u1161\u11a8\u11a8 \u1100\u1100\u1161\u11a8 \u1161\u11a8\u11a8 \u11a8\u1161",
    "\u1100\u1161\u{1f3fb} \u1100\u1161\u11a8\u{1f3fb} \u1100\u1161\u11a8\u11a8\u{1f3fb} \u1100\u1161\u1161\u{1f3fb} \u1161\u{1f3fb} \u11a8\u{1f3fb} \u1100\u1161\u0301\u{1f3fb}",
    "a\u200db z\u200d👩‍👩‍👧‍👦 x👩‍👩\u200d",
    "a\u200d👩 x\u200d👩‍👩 y👩‍👩\u200d\u200d EP",
    "🏴\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}",
    "emoji 🧑🏽‍🚀👨‍👩‍👧‍👦",
    "1\ufe0f\u20e3 keycap",
    "\u0000ctl\u0301end \u0000\u{1f3fb}",
    "ᄀ\u{1f3fb} ᄀ\u0301\u{1f3fb} x\u{1f3fb}",
    "🇹🇷\u0301🇬🇧",
  ];
  for (const text of samples) {
    test(`boundary matches grapheme segmentation: ${JSON.stringify(text.slice(0, 24))}`, () => {
      for (let index = 0; index <= text.length; index++) {
        expect(clampToSafeRevealBoundary(text, index)).toBe(boundaryOf(text, index));
      }
    });
  }

  test("random runs of marks, emoji, flags, jamo and line breaks cut where segmentation does", () => {
    const pieces = ["a", " ", "\n", "\r", "\r\n", "\u0301", "\ufe0f", "\u200d", "😀", "👍🏽", "👩‍👩‍👧", "\u{1f3fb}", "🇹🇷", "\u{1f1f9}", "\u1100", "\u1161", "\u11a8", "각", "नि", "❤", "©"];
    let state = 11;
    const random = (limit: number) => (state = (state * 48271) % 2147483647) % limit;
    for (let round = 0; round < 80; round++) {
      // A few kinds at a time, so runs of one kind get long.
      const kinds = Array.from({ length: 1 + random(4) }, () => pieces[random(pieces.length)]!);
      const text = Array.from({ length: 24 }, () => kinds[random(kinds.length)]!).join("");
      for (let index = 0; index <= text.length; index++) expect([text, index, clampToSafeRevealBoundary(text, index)]).toEqual([text, index, boundaryOf(text, index)]);
    }
  });

  test("a cut in a long line or column of emoji or flags segments only the characters at it", () => {
    const characters = ["😀", "👍🏽", "👩‍👩‍👧‍👦", "🇹🇷", "😀\n", "\n", "\r\n"];
    const wanted = characters.map((character) => Array.from({ length: character.length * 20 }, (_, index) => boundaryOf(character.repeat(21), index)));
    const original = FallbackSegmenter.prototype.segment;
    let longest = 0;
    FallbackSegmenter.prototype.segment = function (this: FallbackSegmenter, input: string) {
      longest = Math.max(longest, input.length);
      return original.call(this, input);
    };
    try {
      for (const [at, character] of characters.entries()) {
        const text = character.repeat(2_000);
        const before = character.length * 1_970;
        wanted[at]!.forEach((cut, index) => expect(clampToSafeRevealBoundary(text, before + index)).toBe(before + cut));
      }
      expect(longest).toBeLessThan(40);
    } finally {
      FallbackSegmenter.prototype.segment = original;
    }
  });

  test("visible reveal scans a local boundary instead of re-segmenting the whole text", () => {
    const original = FallbackSegmenter.prototype.segment;
    let segmented = 0;
    FallbackSegmenter.prototype.segment = function (this: FallbackSegmenter, input: string) {
      segmented += 1;
      return original.call(this, input);
    };
    try {
      const text = `${"Long streamed reply line.\n".repeat(600)}Family 👩‍👩‍👧‍👦 flags 🇹🇷🇬🇧 accented e\u0301`;
      let shown = 0;
      for (let step = 1; step <= 100; step++) {
        const revealed = visibleRevealedText({
          target: text,
          revealed: step * Math.floor(text.length / 101),
        });
        if (revealed.length > 0) shown += 1;
      }
      expect(shown).toBe(100);
      expect(segmented).toBe(0);
    } finally {
      FallbackSegmenter.prototype.segment = original;
    }
  });
});
