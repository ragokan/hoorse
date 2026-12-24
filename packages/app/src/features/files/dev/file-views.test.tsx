// Merged into one file: each former file keeps its tests under its own describe.
// Run: nsh test src/features/files/dev/file-views.test.tsx
import { describe, type App, expect, open, test } from "nsh/test";

describe("file-views.editor.test", () => {
  async function openPage(): Promise<App> {
    const app = await open("./FileViewsEntry.tsx", { clock: {}, platform: "macos", width: 1100, height: 1700 });
    await app.waitFor("id:file-views-page");
    await app.waitFor("id:file-view-section");
    await app.waitFor("id:tool-read-section");
    await app.waitFor("id:tool-write-section");
    await app.waitFor("id:tool-shell-section");
    return app;
  }

  test("the file Source view is a read-only Editor: select-all copies its code, typing changes nothing", async () => {
    using app = await openPage();
    await app.waitFor("id:file-code-editor");
    expect(app.shows("id:file-code-block")).toBe(true);
    // No Markdown block copy button floats over the Editor.
    expect(app.count("label:Copy code")).toBe(0);
    // Press a row to focus the read-only Editor before sending keyboard input.
    await app.press("id:file-code-editor >> text:export const label: string = backoff.name;");
    await app.keyboard.press("mod+a");
    await app.keyboard.press("mod+c");
    await app.waitUntil(() => (app.clipboard() ?? "").includes("findneedle-file"));
    const copied = app.clipboard();
    await app.keyboard.press("x");
    await app.keyboard.press("mod+a");
    await app.keyboard.press("mod+c");
    await app.waitUntil(() => (app.clipboard() ?? "").includes("findneedle-file"));
    expect(app.clipboard()).toBe(copied);
  });

  test("read and write tool details are read-only Editors; the shell stays plain text", async () => {
    using app = await openPage();
    await app.waitFor("id:tool-code-editor >> nth=0");
    expect(app.count("id:tool-code-editor")).toBe(4);
    // The read excerpts' TSX gutters carry the file's own numbers from the offset (128...), one per
    // read host (400px and 200px); the writes beside them have none.
    expect(app.texts().filter((text) => text.startsWith("128\n129\n130")).length).toBe(2);
    expect(app.count("id:tool-code-gutter")).toBe(2);
    // The shell cat beside them is still plain selectable text, not an Editor.
    expect(app.texts().some((text) => text.includes("cat src/retry/backoff.ts"))).toBe(true);
    await app.press("id:tool-code-editor >> nth=0 >> text:return base * 2 ** attempt + jitter; // read-offset-128");
    await app.keyboard.press("mod+a");
    await app.keyboard.press("mod+c");
    await app.waitUntil(() => (app.clipboard() ?? "").includes("read-offset-128"));
  });

  test("at a larger system text size the read gutter still has one number per line", async () => {
    using app = await open("./FileViewsEntry.tsx", { clock: {}, platform: "android", width: 1100, height: 1700, fontScale: 2 });
    await app.waitFor("id:tool-code-gutter >> nth=0");
    const gutter = app.layout("id:tool-code-gutter >> nth=0")!;
    const editor = app.layout("id:tool-code-editor >> nth=0")!;
    expect(gutter.height).toBe(editor.height);
  });

  test("tool code boxes grow with their text to 1,000 rows, then show a 400-row window", async () => {
    using app = await open("./ToolCodeSizingEntry.tsx", { clock: {}, platform: "macos", width: 1100, height: 1200 });
    await app.waitFor("id:tool-code-sizing-page");
    await app.waitFor("id:sizing-read-300-section");
    await app.waitFor("id:sizing-read-1200-offset-section");
    await app.waitFor("id:sizing-read-1200-start-section");
    await app.waitFor("id:sizing-write-1200-section");
    await app.waitFor("id:tool-code-editor >> nth=3");
    const ROW = 24;
    const heights = [0, 1, 2, 3].map((nth) => app.layout("id:tool-code-editor >> nth=" + nth)?.height);
    console.log("TOOL_CODE_SIZING heights=" + JSON.stringify(heights) + " gutterHeight=" + app.layout("id:tool-code-gutter")?.height + " numericCount=" + app.texts().filter((text) => /^\d+$/.test(text)).length + " ones=" + app.texts().filter((text) => text === "1").length + " numericTexts=" + JSON.stringify(app.texts().filter((text) => /^\d+$/.test(text)).slice(0, 12)) + " counts=" + JSON.stringify(app.workCounts()));
    // Inside the cap the box is as tall as its text (rows at the code role's line: 15 × 1.6, 24 px) and the details
    // pane around it - capped at its own maxHeight - is what scrolls, as the TSX code did before.
    expect(heights[0]).toBe(300 * ROW);
    expect(app.layout("id:tool-code-gutter")?.height).toBe(300 * ROW);
    expect(app.texts().some((text) => text.startsWith("128\n129\n130"))).toBe(true);
    // Past the cap the Editor shows a 400-row window and scrolls inside itself, at any offset;
    // the TSX gutter (which could not follow that scroll) is gone in every past-cap case.
    expect(heights[1]).toBe(400 * ROW);
    expect(heights[2]).toBe(400 * ROW);
    expect(heights[3]).toBe(400 * ROW);
    expect(app.count("id:tool-code-gutter")).toBe(1);
    // No past-cap gutter at all (the native gutter at offset 1 cost about 9k extra mount items at
    // 2,000 rows, measured in the ceiling test below): no standalone "1" anywhere - the 300-line
    // read's gutter is the one joined TSX text above.
    expect(app.texts().filter((text) => text === "1").length).toBe(0);
  });

  test("a lone carriage return still numbers the read gutter by the Editor's rows", async () => {
    using app = await open("./ToolCodeCrEntry.tsx", { clock: {}, platform: "macos", width: 1100, height: 800 });
    await app.waitFor("id:tool-code-cr-page");
    await app.waitFor("id:tool-code-editor");
    await app.waitFor("text:export const beta = 2;");
    // The Editor breaks at the CR (three rows: alpha, beta, gamma), so the gutter carries three
    // numbers from the offset; counting only \n gave it two.
    await app.waitUntil(() => app.texts().some((text) => text.startsWith("128\n129\n130")));
    expect(app.texts().some((text) => text.startsWith("128\n129\n130"))).toBe(true);
  });

  test("a 2,000-row read at offset 1 mounts within the ceiling in its past-cap window", async () => {
    using app = await open("./ToolCodeWindowEntry.tsx", { clock: {}, platform: "macos", width: 1100, height: 1200 });
    await app.waitFor("id:tool-code-window-read-toggle");
    await app.waitFor("id:tool-code-window-write-toggle");
    const base = app.workCounts().mountItems;
    // Past the cap at offset 1: no gutter (the native one cost about 9k extra mount items here).
    await app.press("id:tool-code-window-read-toggle");
    await app.waitFor("id:tool-code-editor");
    await app.waitUntil(() => app.texts().some((text) => text.includes("windowreadLine1 =")));
    await app.wait(800);
    const afterRead = app.workCounts().mountItems;
    const readDelta = afterRead - base;
    // Past the cap with no gutter (a write): the same window without the native gutter's rows.
    await app.press("id:tool-code-window-write-toggle");
    await app.waitFor("id:tool-code-editor >> nth=1");
    await app.waitUntil(() => app.texts().some((text) => text.includes("windowwriteLine1 =")));
    await app.wait(800);
    const writeDelta = app.workCounts().mountItems - afterRead;
    console.log(`TOOL_CODE_WINDOW read2000Offset1 mountDelta=${readDelta} write2000 mountDelta=${writeDelta} base=${base}`);
    // Measured here: a 1,000-row window mounted 34,129 items for this read (16,119 without a
    // gutter); a 400-row window with the native gutter still mounted 17,129, so the gutter went
    // and the window keeps a past-cap detail a small page, not a second page of views.
    expect(readDelta).toBeLessThan(12_000);
    expect(writeDelta).toBeLessThan(12_000);
  });

  test("line numbers: the gutter numbers the file's lines from 1, a wrapped line takes one number, and copy leaves them out", async () => {
    using app = await openPage();
    await app.waitFor("id:file-code-editor");
    // The leading run of numbers on the page belongs to the file view (it comes first): 1, 2, 3 ... one per line, so the wrapped line 8 adds none.
    const run = () => {
      const numbers = app.texts().filter((text) => /^\d+$/.test(text)).map(Number);
      const break_ = numbers.findIndex((n, i) => n !== i + 1);
      return break_ < 0 ? numbers : numbers.slice(0, break_);
    };
    await app.waitUntil(() => run().length >= 12);
    expect(run().slice(0, 12)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    // Select all and copy: the clipboard holds the code only, the numbers are not in it.
    await app.press("id:file-code-editor >> text:export const label: string = backoff.name;");
    await app.keyboard.press("mod+a");
    await app.keyboard.press("mod+c");
    await app.waitUntil(() => (app.clipboard() ?? "").includes("findneedle-file"));
    const copied = (app.clipboard() ?? "").split("\n");
    expect(copied[0]).toBe("// Jittered exponential backoff for the dispatcher (findneedle-file).");
    expect(copied[1]).toBe("export function backoff(attempt: number, base = 100): number {");
  });

  test("the code sits on the panel's surface: no card or border around the Editor", async () => {
    using app = await openPage();
    await app.waitFor("id:file-code-editor");
    // The old card was a surface-well fill with rounded corners around the Editor: no layer of the file view paints or rounds now.
    for (const id of ["id:file-code-viewer", "id:file-code-block", "id:file-code-editor"]) {
      const style = app.viewStyle(id);
      expect(style).not.toBeNull();
      expect(style!.backgroundColor ?? null).toBeNull();
      expect(style!.cornerRadii ?? null).toBeNull();
      expect(style!.borderWidths ?? null).toBeNull();
    }
  });
});

describe("file-views.platform.test", () => {
  const ENTRY = "./FileViewsEntry.tsx";

  async function openPage(platform: "macos" | "ios" | "android") {
    const app = await open(ENTRY, { clock: {}, platform, width: 1100, height: 2300 });
    await app.waitFor("id:file-views-page");
    await app.waitFor("id:file-view-section");
    await app.waitFor("id:tool-read-section");
    await app.waitUntil(() => app.count("id:tool-call-details") >= 5);
    return app;
  }

  for (const platform of ["android", "ios"] as const) {
    test(`${platform}: the file view and read/write tool details are read-only Editors`, async () => {
      using app = await openPage(platform);
      // The file Source view is the native Editor on phones too: no fenced block and no card around it.
      await app.waitFor("id:file-code-editor");
      expect(app.shows("id:file-code-block")).toBe(true);
      // Read and write tool details are the native read-only Editor on phones too, with the
      // file's own line numbers in the gutter for reads (offset 128) and none for writes.
      await app.waitFor("id:tool-code-editor >> nth=0");
      expect(app.count("id:tool-code-editor")).toBe(4);
      expect(app.count("id:tool-code-block")).toBe(0);
      expect(app.count("id:tool-code-gutter")).toBe(2);
      const joined = app.texts().join("\n");
      expect(joined).toContain("findneedle-file");
      expect(app.texts().filter((text) => text.startsWith("128\n129\n130")).length).toBe(2);
      // The gutter numbers the lines from 1 on phones too.
      expect(Number(app.texts().find((text) => /^\d+$/.test(text)))).toBe(1);
      expect(joined).toContain("read-offset-128");
      // A read-only Editor still takes focus and selects/copies its text on the phone.
      await app.press("id:tool-code-editor >> nth=0 >> text:return base * 2 ** attempt + jitter; // read-offset-128");
      await app.keyboard.press("mod+a");
      await app.keyboard.press("mod+c");
      await app.waitUntil(() => (app.clipboard() ?? "").includes("read-offset-128"));
    });
  }
});

describe("file-views.caret-scroll.test", () => {
  async function openPage(): Promise<App> {
    const app = await open("./FileCaretEntry.tsx", { clock: {}, platform: "macos", width: 1100, height: 1200 });
    await app.waitFor("id:file-code-editor");
    await app.waitFor("id:tool-code-editor");
    return app;
  }

  // Pressing a visible row focuses its read-only Editor; `app.type` requires an editable input.
  const TOOL_ROW = "id:tool-code-editor >> text:export const caretreadLine1 = compute(1); // caretread-line-1";
  const FILE_ROW = "id:file-code-editor >> text:export const caretfileLine60 = compute(60); // caretfile-line-60";

  const editorY = (app: App) => app.layout("id:tool-code-editor")?.y ?? Number.NaN;

  test("the file view's Editor owns the scroll: its box is the panel height and the line target is in view", async () => {
    using app = await openPage();
    // The Editor fills the 340px frame (minus toolbar and padding); it does not grow to the
    // page's 80 rows inside an outer scroll.
    const box = app.layout("id:file-code-editor");
    expect(box).not.toBeNull();
    expect(box!.height).toBeLessThan(340);
    // The line target (line 60) is in view in the Editor; the first line has scrolled above it.
    // (The headless screen still lists every row the Editor makes, so judge by the rows' places.)
    const row = (n: number) => app.layout(`text:export const caretfileLine${n} = compute(${n}); // caretfile-line-${n}`);
    const target = row(60);
    const first = row(1);
    expect(target).not.toBeNull();
    expect(target!.y).toBeGreaterThanOrEqual(box!.y);
    expect(target!.y).toBeLessThan(box!.y + box!.height);
    expect(first === null || first.y < box!.y).toBe(true);
  });

  test("while the tool code Editor has the focus, the pane keys scroll the details pane", async () => {
    using app = await openPage();
    const y0 = editorY(app);
    expect(Number.isNaN(y0)).toBe(false);
    await app.press(TOOL_ROW);
    // ArrowDown scrolls the pane by a row; the Editor's box moves up with it.
    await app.keyboard.press("down");
    await app.waitUntil(() => editorY(app) < y0 - 5);
    const afterDown = editorY(app);
    // PageDown scrolls a page.
    await app.keyboard.press("pagedown");
    await app.waitUntil(() => editorY(app) < afterDown - 5);
    // Home returns to the top; End goes to the bottom; ArrowUp comes back a row.
    await app.keyboard.press("home");
    await app.waitUntil(() => Math.abs(editorY(app) - y0) <= 1);
    await app.keyboard.press("end");
    await app.waitUntil(() => editorY(app) < y0 - 5);
    const atEnd = editorY(app);
    await app.keyboard.press("up");
    await app.waitUntil(() => editorY(app) > atEnd + 5);
    // Space pages down from the top.
    await app.keyboard.press("home");
    await app.waitUntil(() => Math.abs(editorY(app) - y0) <= 1);
    await app.keyboard.press("space");
    await app.waitUntil(() => editorY(app) < y0 - 5);
    await app.keyboard.press("pageup");
    await app.waitUntil(() => Math.abs(editorY(app) - y0) <= 1);
  });

  test("the pane-key binding is released on blur and on unmount", async () => {
    using app = await openPage();
    const y0 = editorY(app);
    expect(Number.isNaN(y0)).toBe(false);
    // Focused, an arrow scrolls the pane (the binding is live).
    await app.press(TOOL_ROW);
    await app.keyboard.press("down");
    await app.waitUntil(() => editorY(app) < y0 - 5);
    await app.keyboard.press("home");
    await app.waitUntil(() => Math.abs(editorY(app) - y0) <= 1);
    // Blurred (focus moves to the file Editor): arrows move that caret, not the tool pane.
    await app.press(FILE_ROW);
    await app.keyboard.press("down");
    await app.wait(400);
    expect(Math.abs(editorY(app) - y0) <= 1).toBe(true);
    await app.keyboard.press("pagedown");
    await app.wait(400);
    expect(Math.abs(editorY(app) - y0) <= 1).toBe(true);
    // Focused again, the binding is live again.
    await app.press(TOOL_ROW);
    await app.keyboard.press("down");
    await app.waitUntil(() => editorY(app) < y0 - 5);
    await app.keyboard.press("home");
    await app.waitUntil(() => Math.abs(editorY(app) - y0) <= 1);
    // Unmounted and remounted: no leaked binding scrolls the pane before the new Editor is focused.
    await app.press("id:tool-toggle");
    await app.waitUntil(() => app.count("id:tool-code-editor") === 0);
    await app.press("id:tool-toggle");
    await app.waitFor("id:tool-code-editor");
    const y1 = editorY(app);
    await app.keyboard.press("down");
    await app.wait(400);
    expect(Math.abs(editorY(app) - y1) <= 1).toBe(true);
    // Focusing the remounted Editor binds its pane keys again.
    await app.press(TOOL_ROW);
    await app.keyboard.press("down");
    await app.waitUntil(() => editorY(app) < y1 - 5);
  });
});

describe("file-views.perf.test", () => {
  test("a file page and read and write details mount; large files open paged", async () => {
    using app = await open("./FilePerfEntry.tsx", { clock: {}, platform: "macos", width: 1100, height: 1200 });
    await app.waitFor("id:fileperf-page");
    await app.waitFor("text:/page opens here/");
    await app.waitFor("text:/read opens here/");
    const before = app.workCounts();
    console.log(`FILE_VIEWS_PERF initial ops=${before.ops} mountItems=${before.mountItems} commits=${before.commits}`);
    expect(before.ops).toBeGreaterThan(0);
    expect(before.mountItems).toBeLessThan(20_000);

    await app.press("id:fileperf-open-5000");
    await app.waitFor("text:/large5k opens here/");
    await app.waitFor("text:5,001 lines");
    const fiveK = app.workCounts();
    console.log(`FILE_VIEWS_PERF open5000 ops=${fiveK.ops} mountDelta=${fiveK.mountItems - before.mountItems} mountItems=${fiveK.mountItems}`);
    expect(fiveK.ops).toBeGreaterThan(before.ops);
    expect(fiveK.mountItems - before.mountItems).toBeLessThan(20_000);

    await app.press("id:fileperf-open-50000");
    await app.waitFor("text:/large50k opens here/");
    await app.waitFor("text:/50,001 lines/");
    const fiftyK = app.workCounts();
    console.log(`FILE_VIEWS_PERF open50000 ops=${fiftyK.ops} mountDelta=${fiftyK.mountItems - fiveK.mountItems} mountItems=${fiftyK.mountItems}`);
    expect(fiftyK.ops).toBeGreaterThan(fiveK.ops);
    expect(fiftyK.mountItems - fiveK.mountItems).toBeLessThan(20_000);
    await app.waitFor("id:file-code-editor");
    await app.waitFor("id:tool-code-editor >> nth=0");
  });
  // The desktop Source view reads a 20,000-line file as one Editor: the whole file, far past the old page bound,
  // is one view, and only the rows on screen are mounted.
  test("a 20,000-line file reads in one Editor on desktop: one view, only the rows on screen numbered", async () => {
    using app = await open("./FilePerfEntry.tsx", { clock: {}, platform: "macos", width: 1100, height: 1200 });
    await app.waitFor("id:fileperf-page");
    const before = app.workCounts();
    await app.press("id:fileperf-open-20000");
    await app.waitFor("text:/large20k opens here/");
    await app.waitFor("id:file-code-editor");
    const after = app.workCounts();
    console.log(`FILE_VIEWS_LARGE20K mountDelta=${after.mountItems - before.mountItems}`);
    // The file view comes first on the page: its leading run of numbers is the rows on screen, 1 down the top of the
    // file. (The tool details on the page have their own gutters, which restart at their own lines.)
    const numbers = app.texts().filter((text) => /^\d+$/.test(text)).map(Number);
    const break_ = numbers.findIndex((n, i) => n !== i + 1);
    const shown = break_ < 0 ? numbers.length : break_;
    expect(shown).toBeGreaterThan(0);
    expect(shown).toBeLessThan(1000);
  });
});

describe("code-view.menu.test", () => {
  const MACOS = { platform: "macos" as const, width: 900, height: 700 };
  const PHONE = { platform: "android" as const, width: 412, height: 915, safeArea: { top: 24, bottom: 24 } };
  const EDITOR = "id:code-view-editor";
  // A code row inside the Editor: on a real host the Editor's rows take the secondary click, so
  // the menu has to come from the Editor's own onContextMenu, not a wrapper around it.
  const ROW = "text:export const label: string = backoff.name;";
  const SELECT_ALL = "id:code-view-editor-menu-select-all";
  const COPY = "id:code-view-editor-menu-copy";

  async function openEntry(size: typeof MACOS | typeof PHONE): Promise<App> {
    const app = await open("./CodeViewEntry.tsx", size);
    await app.waitFor(EDITOR);
    await app.waitFor("id:code-view-hscroll");
    return app;
  }

  test("macOS: a right-click on the code opens Copy / Select all; Select all then Copy copies the code", async () => {
    using app = await openEntry(MACOS);
    await app.rightClick(ROW);
    await app.waitFor(SELECT_ALL);
    await app.waitFor(COPY);
    expect(app.shows(SELECT_ALL)).toBe(true);
    expect(app.shows(COPY)).toBe(true);
    // Select all alone copies nothing yet.
    await app.press(SELECT_ALL);
    await app.waitFor(SELECT_ALL, { state: "gone" });
    expect((app.clipboard() ?? "").includes("findneedle-code-view")).toBe(false);
    // Copy with the selection in place puts the code on the clipboard.
    await app.rightClick(ROW);
    await app.waitFor(COPY);
    await app.press(COPY);
    await app.waitUntil(() => (app.clipboard() ?? "").includes("findneedle-code-view"));
    // The whole text was copied, not only its first line: the last line is on the clipboard too.
    await app.waitUntil(() => (app.clipboard() ?? "").includes("backoff.name"));
  });

  test("macOS: Copy with no selection copies the whole code, not one line", async () => {
    using app = await openEntry(MACOS);
    // Nothing selected (no Select all): Copy must take the whole text, where the Editor's own
    // copy with only a caret takes just the caret's line.
    await app.rightClick(ROW);
    await app.waitFor(COPY);
    await app.press(COPY);
    await app.waitUntil(() => (app.clipboard() ?? "").includes("findneedle-code-view"));
    await app.waitUntil(() => (app.clipboard() ?? "").includes("backoff.name"));
  });

  test("Android phone: a long-press on the code opens Copy / Select all; Copy takes the word the long-press selected", async () => {
    using app = await openEntry(PHONE);
    // Behaviour change, plainly: the long-press is the Editor's own touch gesture - it selects
    // the word under the finger and only then reports onContextMenu - so Copy takes that word.
    // (Under the old wrapper menu the second long-press kept a Select-all selection and copied
    // the whole text; the popover flow cannot, because the Editor owns the touch.) The whole
    // text after Select all is pinned by the macOS flows above, through the same handler, where
    // a right-click does not disturb the selection. Tool read/write details mount this view on
    // phones too.
    await app.longPress(ROW);
    await app.waitFor(SELECT_ALL);
    await app.waitFor(COPY);
    expect(app.shows(SELECT_ALL)).toBe(true);
    expect(app.shows(COPY)).toBe(true);
    await app.press(COPY);
    await app.waitUntil(() => (app.clipboard() ?? "").length > 0);
    const copiedWord = app.clipboard() ?? "";
    expect(copiedWord.length).toBeGreaterThan(0);
    expect(copiedWord.includes("findneedle-code-view")).toBe(false);
    expect("export const label: string = backoff.name;".includes(copiedWord)).toBe(true);
    // Select all alone copies nothing yet; a fresh long-press then re-selects its word, and
    // Copy takes that word again (strictly: a substring of the row, never the whole text).
    await app.longPress(ROW);
    await app.waitFor(SELECT_ALL);
    await app.press(SELECT_ALL);
    await app.waitFor(SELECT_ALL, { state: "gone" });
    expect((app.clipboard() ?? "").includes("findneedle-code-view")).toBe(false);
    await app.longPress(ROW);
    await app.waitFor(COPY);
    await app.press(COPY);
    await app.waitUntil(() => (app.clipboard() ?? "").length > 0 && !(app.clipboard() ?? "").includes("findneedle-code-view"));
    const copiedWord2 = app.clipboard() ?? "";
    expect(copiedWord2.length).toBeGreaterThan(0);
    expect("export const label: string = backoff.name;".includes(copiedWord2)).toBe(true);
  });

  test("macOS: the menu lands near the right-click point, including at the bottom of a tall file view", async () => {
    using app = await openEntry(MACOS);
    await app.waitFor("id:code-view-tall-editor");
    const TALL_COPY = "id:code-view-tall-editor-menu-copy";
    const TALL_CONTENT = "id:code-view-tall-editor-menu-content";
    const topRowSelector = "id:code-view-tall-editor >> text:export const tallLine2 = 2; // tall-line-2";
    // Near the top of the tall view: the menu opens at the row (the headless right-click lands
    // mid-row, so its left edge is within the row plus half its width).
    await app.rightClick(topRowSelector);
    await app.waitFor(TALL_COPY);
    const topRow = app.layout(topRowSelector)!;
    const topMenu = app.layout(TALL_CONTENT)!;
    expect(topMenu.y).toBeGreaterThanOrEqual(topRow.y - 5);
    expect(topMenu.y).toBeLessThanOrEqual(topRow.y + 48);
    expect(topMenu.x).toBeGreaterThanOrEqual(topRow.x - 10);
    expect(topMenu.x).toBeLessThanOrEqual(topRow.x + topRow.width + 90);
    await app.press(TALL_COPY);
    await app.waitFor(TALL_COPY, { state: "gone" });
    // Near the bottom: scroll the tall Editor to its end with the caret (its rows below the
    // box are off-window until then), then right-click near the last line: the menu stays
    // beside the row (flipped up), not below the tall view.
    // Press a row to focus the read-only Editor; `app.type` requires an editable input.
    await app.press(topRowSelector);
    // PageDown walks the caret (and the Editor's scroll) to the last lines.
    for (let i = 0; i < 6; i++) await app.keyboard.press("pagedown");
    const tallBox = app.layout("id:code-view-tall-editor")!;
    const lastRow = () => app.layout("text:export const tallLine90 = 90; // tall-line-90");
    await app.waitUntil(() => { const r = lastRow(); return r !== null && r.y >= tallBox.y && r.y < tallBox.y + tallBox.height; });
    await app.rightClick("text:export const tallLine88 = 88; // tall-line-88");
    await app.waitFor(TALL_COPY);
    const bottomRow = app.layout("text:export const tallLine88 = 88; // tall-line-88")!;
    const bottomMenu = app.layout(TALL_CONTENT)!;
    expect(bottomMenu.y + bottomMenu.height).toBeLessThanOrEqual(bottomRow.y + bottomRow.height + 48);
    expect(bottomMenu.y).toBeGreaterThanOrEqual(bottomRow.y - bottomMenu.height - 12);
    expect(bottomMenu.x).toBeGreaterThanOrEqual(bottomRow.x - 10);
    expect(bottomMenu.x).toBeLessThanOrEqual(bottomRow.x + bottomRow.width + 90);
  });

  test("phone: scrolling the code right registers with the drawer; scrolling back and unmounting clear it", async () => {
    using app = await openEntry(PHONE);
    expect(app.texts()).toContain("not-scrolled-right");
    // Headless drags select in an Editor (a finger drag on a Scroll view is what scrolled the old
    // CodeScroll), so drive its sideways scroll with the caret instead: to the long line's end the
    // Editor scrolls right to keep the caret in view, and the drawer must know.
    // Press the first row so the caret starts two lines above the long line.
    await app.press(`${EDITOR} >> text:/^\\/\\/ a needle for the clipboard: findneedle-code-view$/`);
    await app.keyboard.press("down");
    await app.keyboard.press("down");
    await app.keyboard.press("end");
    await app.waitUntil(() => app.texts().includes("scrolled-right"));
    // Back to the line's start: the code scrolls back and the report clears.
    await app.keyboard.press("home");
    await app.keyboard.press("home");
    await app.waitUntil(() => app.texts().includes("not-scrolled-right"));
    // Scroll right again, then unmount the code view: its cleanup unregisters.
    await app.keyboard.press("end");
    await app.waitUntil(() => app.texts().includes("scrolled-right"));
    await app.press("id:code-view-toggle");
    await app.waitFor("id:code-view-hidden");
    await app.waitUntil(() => app.texts().includes("not-scrolled-right"));
  });
});
