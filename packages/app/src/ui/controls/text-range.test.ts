// nsh test src/ui/controls/text-range.test.ts
import { expect, test } from "nsh/test";
import { textRangeLineBounds, type TextRangeLine } from "./text-range";

const line = (text: string, y: number, width = 100): TextRangeLine => ({ text, bounds: { origin: { x: 0, y }, size: { width, height: 18 } } });
const CONTENT = "first line\nsecond line that wraps\n\nfourth";

test("finds the lines a range covers, with the breaks in the lines' texts", () => {
  const lines = [line("first line\n", 0, 70), line("second line that ", 18, 120), line("wraps\n", 36, 40), line("\n", 54, 0), line("fourth", 72, 45)];
  expect(textRangeLineBounds(lines, 0, 5, CONTENT)).toEqual({ origin: { x: 0, y: 0 }, size: { width: 70, height: 18 } });
  const wraps = CONTENT.indexOf("wraps");
  expect(textRangeLineBounds(lines, wraps, wraps + 5, CONTENT)!.origin.y).toBe(36);
  expect(textRangeLineBounds(lines, CONTENT.indexOf("fourth"), undefined, CONTENT)!.origin.y).toBe(72);
  // Across a wrap: both lines, the wider one's width.
  const across = textRangeLineBounds(lines, CONTENT.indexOf("that"), wraps + 5, CONTENT)!;
  expect(across.origin.y).toBe(18);
  expect(across.size).toEqual({ width: 120, height: 36 });
  // The break a line ends with is its own.
  expect(textRangeLineBounds(lines, CONTENT.indexOf("\n"), undefined, CONTENT)!.origin.y).toBe(0);
});

test("places lines whose texts leave out the breaks and wrap spaces by the content", () => {
  const lines = [line("first line", 0), line("second line that", 18), line("wraps", 36), line("", 54), line("fourth", 72)];
  const wraps = CONTENT.indexOf("wraps");
  expect(textRangeLineBounds(lines, wraps, wraps + 5, CONTENT)!.origin.y).toBe(36);
  expect(textRangeLineBounds(lines, CONTENT.indexOf("fourth"), undefined, CONTENT)!.origin.y).toBe(72);
  // The space a line wrapped at belongs to the line before the wrap.
  expect(textRangeLineBounds(lines, CONTENT.indexOf("that") + 4, undefined, CONTENT)!.origin.y).toBe(18);
});

test("without the content the lines' texts are taken back to back; out of range is null", () => {
  const lines = [line("abc\n", 0), line("def", 18)];
  expect(textRangeLineBounds(lines, 5)!.origin.y).toBe(18);
  expect(textRangeLineBounds(lines, 3)!.origin.y).toBe(0);
  expect(textRangeLineBounds(lines, 99)).toBeNull();
  expect(textRangeLineBounds([], 0)).toBeNull();
  expect(textRangeLineBounds(lines, -1)).toBeNull();
});