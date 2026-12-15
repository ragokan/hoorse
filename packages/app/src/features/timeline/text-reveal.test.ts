// NSH's TextView streaming repair holds back a fence's opening line and the start of its closer,
// so streaming text no longer needs Hoorse's own partial-closing-fence holdback: for every
// partial-fence prefix, the streaming parse of the raw text reads exactly like the parse of
// the text the old JS holdback produced. The old logic is kept here as the oracle.
//   nsh test src/features/timeline/text-reveal.test.ts
import { describe, expect, test } from "nsh/test";
import { TextView } from "nsh/base";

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
  return marker === open.marker && run[1]!.length < open.length ? text.slice(0, lastBreak + 1) : text;
}

const STREAMING = { math: false, alerts: true, html: false, preserveLineBreaks: true, streaming: true } as const;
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