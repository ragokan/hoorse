// Tool-call diffs on nsh's native DiffView, over the screenshot fixture page (diff-themes): the edit
// cases draw as native rows (whole-line texts, bare +/- signs, gutter rows named by side and line), the
// too-large and empty states stay the app's, and a write tool call keeps today's highlighted-code section.
//   nsh test src/features/timeline/dev/timeline.diff-native.test.tsx
import { expect, open, test } from "nsh/test";
import { warmUp } from "../../../testing/warm-up";
import { DEFAULT_APPEARANCE_SETTINGS, lineHeightOf } from "../../../ui";

/** A diff row's pitch: the default Mac code size on the code line (13.5 × 1.6 rounds to 22). */
const CODE_PITCH = lineHeightOf(DEFAULT_APPEARANCE_SETTINGS.pointer.codeFontSize, "code");

await warmUp("./DiffThemesEntry.tsx", { platform: "macos", width: 1100, height: 2600 });
await warmUp("./DiffFixEntry.tsx", { platform: "macos", width: 1100, height: 1200 });

test("edit and patch cases draw as native diff rows; write keeps its highlighted section", async () => {
  const app = await open("./DiffThemesEntry.tsx", { clock: {}, platform: "macos", width: 1100, height: 2600 });
  await app.waitFor("id:diff-themes-page");
  await app.waitFor("text:/past the preview limit/");
  await app.wait(1200);
  const texts = app.texts();
  // Native line texts carry no +/- prefix (the signs are separate gutter texts); today's TSX lines did.
  expect(texts).toContain("  const base = Math.min(30, 2 ** attempt) + jitter;");
  expect(texts).toContain("const a = 2;");
  expect(texts).toContain("new = 2");
  expect(texts).toContain("+");
  expect(texts).toContain("\u2212");
  // No line numbers anywhere, including the mid-file patch whose @@ starts at line 42 (its gutter
  // rows are still named by file line, but no number text draws).
  expect(texts).not.toContain("42");
  // The first diff is sized to its rows: 12 rows at the 24pt pitch of the 15pt code size (its texts
  // end in a break, so the old viewer's trailing blank row is back), plus the insets.
  const first = app.layout("id:diff-viewer >> nth=0");
  expect(first).not.toBeNull();
  expect(first!.height).toBeGreaterThanOrEqual(294);
  expect(first!.height).toBeLessThanOrEqual(304);
  // The app's own states stay: too large shows its state, the empty edit its empty label.
  await app.waitFor("text:/This diff is too large to preview/");
  expect(app.count("id:diff-too-large")).toBe(1);
  expect(texts).toContain("No changes to display");
  // Write is not a diff: on desktop its content draws in ReadOnlyCodeView (native/file-views), so the
  // string takes the theme's syntax colours (the default Monokai Pro Darker's yellow).
  expect(app.spanStyle('text:"written"').color).toBe("#fce566ff");
  app.dispose();
});

test("e1: a last line that gains a following line is not shown removed and re-added", async () => {
  const app = await open("./DiffFixEntry.tsx", { clock: {}, platform: "macos", width: 1100, height: 1200 });
  await app.waitFor("id:diff-fix-page");
  await app.waitFor("text:/e1 edit/");
  await app.wait(800);
  const first = "id:diff-viewer >> nth=0";
  // Line b (old line 2) is context, not a removal; c is the only addition (new line 3).
  expect(app.count(`${first} >> id:diff-line:old:2`)).toBe(0);
  expect(app.count(`${first} >> id:diff-line:new:3`)).toBeGreaterThan(0);
  app.dispose();
});

test("crlf: an LF-to-CRLF-only edit shows no change", async () => {
  const app = await open("./DiffFixEntry.tsx", { clock: {}, platform: "macos", width: 1100, height: 1200 });
  await app.waitFor("id:diff-fix-page");
  await app.waitFor("text:/crlf edit/");
  await app.wait(800);
  const second = "id:diff-viewer >> nth=1";
  // Both lines are context (new line 2 exists) and no + or − sign draws in this diff.
  expect(app.count(`${second} >> id:diff-line:new:2`)).toBeGreaterThan(0);
  expect(app.count(`${second} >> text:+`)).toBe(0);
  expect(app.count(`${second} >> text:\u2212`)).toBe(0);
  app.dispose();
});

test("streaming: a growing edit costs flat mount work per press (100 to 500 lines)", async () => {
  const app = await open("./DiffFixEntry.tsx", { clock: {}, platform: "macos", width: 1100, height: 1200 });
  await app.waitFor("id:diff-fix-page");
  await app.waitFor("text:/line99 = 99/");
  await app.wait(1500);
  let prev = app.workCounts();
  const deltas: number[] = [];
  for (let press = 0; press < 20; press++) {
    await app.press("id:diff-fix-grow");
    await app.waitFor(`text:/line${119 + press * 20} =/`);
    await app.wait(250);
    const now = app.workCounts();
    const delta = now.mountItems - prev.mountItems;
    console.log(`DIFFSTREAM press=${press} lines=${120 + press * 20} mountDelta=${delta} opsDelta=${now.ops - prev.ops}`);
    deltas.push(delta);
    prev = now;
  }
  // The DiffView is updated in place, not remounted: a remount cost ~39 items a row (4,451 at 120 lines
  // growing to 19,271 at 500). Settled, each press now costs a flat ~620 plus DiffView's own ~2 items a
  // row to refresh its lines, so the growth over the whole run stays under 800 while the diff quintuples.
  expect(deltas.every((delta) => delta <= 1800)).toBe(true);
  expect(deltas[deltas.length - 1]! - deltas[0]!).toBeLessThanOrEqual(800);
  app.dispose();
});

test("accessibility: the diff-viewer node is named with the diff, as the TSX viewer's was", async () => {
  const app = await open("./DiffFixEntry.tsx", { clock: {}, platform: "macos", width: 1100, height: 1200 });
  await app.waitFor("id:diff-fix-page");
  await app.waitFor("text:/e1 edit/");
  await app.wait(800);
  // The TSX viewer's node took its name from its lines' texts (trimmed, joined with spaces):
  // context "a", context "b", added "+c".
  expect(app.accessibility("id:diff-viewer >> nth=0")?.name).toBe("a b +c");
  app.dispose();
});

test("binary: a mixed patch shows today's differ line, no zero-count header", async () => {
  const app = await open("./DiffFixEntry.tsx", { clock: {}, platform: "macos", width: 1100, height: 1200 });
  await app.waitFor("id:diff-fix-page");
  await app.waitFor("text:/mixed binary patch/");
  await app.wait(800);
  const texts = app.texts();
  // All three binary sections (alone, first in the mixed patch, and the plain-style one between
  // hunks) read as today's muted line, once each.
  expect(texts.filter((t) => t === "Binary files a/assets/chart.bin and b/assets/chart.bin differ").length).toBe(2);
  expect(texts.filter((t) => t === "Binary files img.bin and img2.bin differ").length).toBe(1);
  expect(texts).not.toContain("+0");
  expect(texts).toContain("const b = 2;");
  app.dispose();
});

test("a script's input wraps in a permission card and scrolls sideways in the sheet", async () => {
  const app = await open("./DiffFixEntry.tsx", { clock: {}, platform: "macos", width: 1100, height: 1200 });
  await app.waitFor("id:diff-fix-page");
  await app.waitFor("text:/wrapmark/");
  await app.wait(800);
  const page = app.layout("id:diff-fix-page")!;
  // The sheet keeps one line, longer than the column (it scrolls); the card breaks it over lines inside the column.
  const scrolling = app.layout("text:/scrollmark/ >> nth=0")!;
  const wrapped = app.layout("text:/wrapmark/ >> nth=0")!;
  expect(scrolling.width).toBeGreaterThan(820);
  expect(wrapped.width).toBeLessThanOrEqual(820);
  expect(wrapped.height).toBeGreaterThan(2 * 19);
  expect(wrapped.x + wrapped.width).toBeLessThanOrEqual(page.x + page.width);
  app.dispose();
});

// The fixture page's last diffs are a long changed line in the sheet (scrolls) and in a card (wraps on a phone); the
// streaming edit is the last viewer.
async function openLongDiffs(width: number) {
  const app = await open("./DiffFixEntry.tsx", { clock: {}, platform: "macos", width, height: 1600 });
  await app.waitFor("id:diff-fix-page");
  await app.waitFor("text:/wrapline/ >> nth=0");
  await app.wait(1000);
  const total = app.count("id:diff-viewer");
  return { app, sheet: `id:diff-viewer >> nth=${total - 3}`, card: `id:diff-viewer >> nth=${total - 2}` };
}

test("a phone's permission card wraps a long diff line under its code, the sheet scrolls it sideways", async () => {
  const { app, sheet, card } = await openLongDiffs(384);
  const one = app.layout(sheet)!;
  const wrapped = app.layout(card)!;
  // The sheet's lines stay one row each (4 rows of 24 and the insets) and run past the view; the card's break over rows inside it.
  expect(one.height).toBeLessThan(112);
  expect(app.layout(`${sheet} >> text:/query=old/`)!.width).toBeGreaterThan(one.width);
  expect(wrapped.height).toBeGreaterThan(2 * one.height);
  const segments = app.count(`${card} >> text:/query=|wrapline/`);
  expect(segments).toBeGreaterThanOrEqual(4);
  for (let i = 0; i < segments; i++) {
    const at = app.layout(`${card} >> text:/query=|wrapline/ >> nth=${i}`)!;
    expect(at.x + at.width).toBeLessThanOrEqual(wrapped.x + wrapped.width);
  }
  // The signs stay one per changed line, in the gutter, at the line's first row; the continuation rows start at the code's x.
  expect(app.count(`${card} >> text:+`)).toBe(1);
  expect(app.count(`${card} >> text:\u2212`)).toBe(1);
  const minus = app.layout(`${card} >> text:\u2212`)!;
  const first = app.layout(`${card} >> text:/export const wrapline/ >> nth=0`)!;
  const rest = app.layout(`${card} >> text:/query=old/`)!;
  expect(minus.y).toBe(first.y);
  expect(first.x).toBeGreaterThan(minus.x + minus.width);
  expect(rest.x).toBe(first.x);
  expect(rest.y).toBeGreaterThan(first.y);
  // The line's tint (its gutter's, here) runs the whole wrapped line, not its first row.
  const gutter = app.layout(`${card} >> id:diff-line:old:2`)!;
  expect(gutter.height).toBeGreaterThanOrEqual(rest.y + rest.height - first.y);
  expect(app.viewStyle(`${card} >> id:diff-line:old:2`)?.backgroundColor).toBe("#f871711f");
  app.dispose();
});

test("a wide permission card's diff keeps scrolling sideways", async () => {
  const { app, card } = await openLongDiffs(1100);
  const view = app.layout(card)!;
  expect(view.height).toBeLessThan(112);
  expect(app.layout(`${card} >> text:/query=old/`)!.width).toBeGreaterThan(view.width);
  app.dispose();
});

test("binary: a differ line is one code row, the pitch the viewer budgets", async () => {
  const app = await open("./DiffFixEntry.tsx", { clock: {}, platform: "macos", width: 1100, height: 1200 });
  await app.waitFor("id:diff-fix-page");
  await app.waitFor("text:/plain binary patch/");
  await app.wait(800);
  // The code line (the rows' and the viewer's pitch), not the pitch plus a padding of 4 above and below.
  expect(app.layout("text:Binary files img.bin and img2.bin differ")?.height).toBe(CODE_PITCH);
  app.dispose();
});

test("final newline: a patch with no heading that changes only the final break shows its − and + rows", async () => {
  const app = await open("./DiffFixEntry.tsx", { clock: {}, platform: "macos", width: 1100, height: 1200 });
  await app.waitFor("id:diff-fix-page");
  await app.waitFor("text:/final newline only, patch \\(new side bare\\)/");
  await app.wait(800);
  // `\ No newline at end of file` after the − line (the old side bare) and after the + line (the new side bare).
  for (const viewer of ["id:diff-viewer >> nth=8", "id:diff-viewer >> nth=9"]) {
    expect(app.count(`${viewer} >> text:\u2212`)).toBe(1);
    expect(app.count(`${viewer} >> text:+`)).toBe(1);
    expect(app.layout(viewer)?.height).toBe(2 * CODE_PITCH + 10);
  }
  app.dispose();
});

test("final newline: adding or removing only the final break shows, as the old viewer did", async () => {
  const app = await open("./DiffFixEntry.tsx", { clock: {}, platform: "macos", width: 1100, height: 1200 });
  await app.waitFor("id:diff-fix-page");
  await app.waitFor("text:/final newline added/");
  await app.wait(800);
  // Sections after the mixed binary one: final-newline-added, -removed, trailing-blanks.
  const added = "id:diff-viewer >> nth=4";
  const removed = "id:diff-viewer >> nth=5";
  const blanks = "id:diff-viewer >> nth=6";
  expect(app.count(`${added} >> id:diff-line:new:2`)).toBeGreaterThan(0);
  expect(app.count(`${added} >> text:+`)).toBe(1);
  expect(app.count(`${removed} >> id:diff-line:old:2`)).toBeGreaterThan(0);
  expect(app.count(`${removed} >> text:\u2212`)).toBe(1);
  expect(app.count(`${blanks} >> id:diff-line:new:3`)).toBeGreaterThan(0);
  expect(app.count(`${blanks} >> id:diff-line:new:4`)).toBeGreaterThan(0);
  expect(app.count(`${blanks} >> text:+`)).toBe(2);
  app.dispose();
});
