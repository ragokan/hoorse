// Tool rows in a group and outside it read at the summary row's size: the title has the summary's
// font size, its weight is at most one weight step heavier, the target is no larger than the title,
// and the row's glyph and chevron are no larger than the summary row's own. A single tool row (verb and
// target, finished or running with its shimmer) reads in the summary's colour, face, weight and size.
//   nsh test src/features/timeline/dev/tool-row-size.test.tsx
import { type App, expect, open, test } from "nsh/test";

const ENTRY = "../../../../dev/FixtureApp.tsx";
const ROUTE = "@hoorse:app/last-route";
const SESSION = JSON.stringify({ kind: "session", sessionId: "ses_fx_timeline", hostId: "local" });
const WEIGHT_STEPS = [400, 500, 550, 600, 650, 700];
const SUMMARY = "Thought 1 time and ran 1 command";

function headerIndex(app: App, startsWith: string): number {
  const count = app.count("id:tool-call-badge-header");
  for (let index = 0; index < count; index++) {
    if (app.accessibility(`id:tool-call-badge-header >> nth=${index}`)?.label?.startsWith(startsWith)) return index;
  }
  return -1;
}

for (const [platform, width] of [["android", 384], ["macos", 1280]] as const) {
  test(platform + ": a tool row's title, mono target and icons stay within its summary row's size", async () => {
    const app = await open(ENTRY, {
      platform,
      width,
      height: platform === "android" ? 850 : 800,
      colorScheme: "dark",
      storage: { [ROUTE]: SESSION, "@hoorse:app-settings": JSON.stringify({ theme: "monokaiDarker" }) },
    });
    await app.waitFor("id:launch-cover", { state: "gone", timeout: 10000 });
    await app.waitFor("text:Here's the plan for hardening the dispatcher:", { timeout: 10000 });
    try {
      await app.scroll("id:agent-stream-list", 9999);
    } catch {
      // already at the end
    }
    const groups = app.count("id:tool-call-group");
    await app.press(`id:tool-call-group >> id:tool-call-badge-header >> nth=${groups - 1}`);
    const sheet = app.count("id:tool-call-group-sheet-calls") > 0;
    const rows = sheet ? "id:tool-call-group-sheet-calls" : "id:tool-call-group-details";
    await app.waitFor(rows + " >> id:tool-call-badge-header");

    const summary = app.spanStyle("id:tool-call-group >> text:" + SUMMARY);
    const thinking = app.spanStyle(rows + " >> text:Thinking");
    const shell = app.spanStyle(rows + " >> text:Shell");
    const target = app.spanStyle(rows + " >> text:bun test --watch");
    for (const title of [thinking, shell]) {
      expect(title.fontSize).toBe(summary.fontSize);
      const step = WEIGHT_STEPS.indexOf(title.fontWeight) - WEIGHT_STEPS.indexOf(summary.fontWeight);
      expect(step).toBeGreaterThanOrEqual(0);
      expect(step).toBeLessThanOrEqual(1);
    }
    // The mono detail reads at the code size, capped at the title's size.
    expect(target.fontSize).toBeLessThanOrEqual(shell.fontSize);

    // A row outside the group follows the same rule.
    const standalone = headerIndex(app, "Edit src/dispatch/backoff.ts");
    expect(standalone).toBeGreaterThanOrEqual(0);
    const outside = app.spanStyle(`id:tool-call-badge-header >> nth=${standalone} >> text:Edit >> nth=0`);
    expect(outside.fontSize).toBe(summary.fontSize);
    const outsideStep = WEIGHT_STEPS.indexOf(outside.fontWeight) - WEIGHT_STEPS.indexOf(summary.fontWeight);
    expect(outsideStep).toBeGreaterThanOrEqual(0);
    expect(outsideStep).toBeLessThanOrEqual(1);

    // Icons: the glyph and the chevron are no larger than the summary row's own, centred on the title.
    const group = `id:tool-call-group >> nth=${groups - 1}`;
    const summaryGlyph = app.layout(group + " >> id:tool-summary-glyph")!;
    const rowGlyph = app.layout(rows + " >> id:tool-row-glyph >> nth=0")!;
    const summaryChevron = app.layout(group + " >> id:tool-summary-chevron")!;
    const rowChevron = app.layout(rows + " >> id:tool-row-chevron >> nth=0")!;
    expect(rowGlyph.width).toBeLessThanOrEqual(summaryGlyph.width);
    expect(rowGlyph.height).toBeLessThanOrEqual(summaryGlyph.height);
    expect(rowChevron.width).toBeLessThanOrEqual(summaryChevron.width);
    expect(rowChevron.height).toBeLessThanOrEqual(summaryChevron.height);
    const titleBox = app.layout(rows + " >> text:Thinking")!;
    expect(Math.abs(rowGlyph.y + rowGlyph.height / 2 - (titleBox.y + titleBox.height / 2))).toBeLessThanOrEqual(1.5);
    app.dispose();
  });
}

/** The texts of the `nth` badge header (its label, its target, and a running row's shimmer copies of both). */
function headerStyles(app: App, nth: number, texts: string[]) {
  const header = `id:tool-call-badge-header >> nth=${nth}`;
  return texts.flatMap((text) => {
    const count = app.count(`${header} >> text:${text}`);
    return Array.from({ length: count }, (_, i) => ({ text, style: app.spanStyle(`${header} >> text:${text} >> nth=${i}`) }));
  });
}

for (const [platform, width] of [["macos", 1280], ["android", 384]] as const) {
  test(platform + ": a single tool row (verb and target, finished or running) reads in the group summary's style", async () => {
    const app = await open(ENTRY, {
      platform,
      width,
      height: platform === "android" ? 850 : 800,
      colorScheme: "dark",
      storage: { [ROUTE]: SESSION, "@hoorse:app-settings": JSON.stringify({ theme: "monokaiDarker" }) },
    });
    await app.waitFor("id:launch-cover", { state: "gone", timeout: 10000 });
    await app.waitFor("text:Here's the plan for hardening the dispatcher:", { timeout: 10000 });
    try {
      await app.scroll("id:agent-stream-list", 9999);
    } catch {
      // already at the end
    }
    // Nothing hovered: a row's hover colour is not its resting one.
    if (platform === "macos") await app.hover("text:Here's the plan for hardening the dispatcher:");
    const summary = app.spanStyle("id:tool-call-group >> text:" + SUMMARY);
    const same = (label: string, style: ReturnType<App["spanStyle"]>) => {
      expect({ label, color: style.color, fontFamily: style.fontFamily, fontWeight: style.fontWeight, fontSize: style.fontSize }).toEqual({
        label,
        color: summary.color,
        fontFamily: summary.fontFamily,
        fontWeight: summary.fontWeight,
        fontSize: summary.fontSize,
      });
    };
    // A finished read outside a group: "Read" and its path.
    const finished = headerIndex(app, "Read src/dispatch/legacy.ts");
    expect(finished).toBeGreaterThanOrEqual(0);
    const finishedTexts = headerStyles(app, finished, ["Read", "src/dispatch/legacy.ts"]);
    expect(finishedTexts.length).toBe(2);
    for (const { text, style } of finishedTexts) same("finished " + text, style);
    // The running edit (the turn still waiting): its label, its target and the shimmer's copies of them all share the
    // summary's face, weight and size, so the band stays on the words.
    const running = headerIndex(app, "Edit src/dispatch/backoff.ts");
    expect(running).toBeGreaterThan(finished);
    const runningTexts = headerStyles(app, running, ["Edit", "src/dispatch/backoff.ts"]);
    expect(runningTexts.length).toBeGreaterThanOrEqual(4);
    for (const { text, style } of runningTexts) {
      expect([text, style.fontFamily, style.fontWeight, style.fontSize]).toEqual([text, summary.fontFamily, summary.fontWeight, summary.fontSize]);
    }
    // A shell row inside the group: "Shell" and its command.
    const groups = app.count("id:tool-call-group");
    await app.press(`id:tool-call-group >> id:tool-call-badge-header >> nth=${groups - 1}`);
    const rows = app.count("id:tool-call-group-sheet-calls") > 0 ? "id:tool-call-group-sheet-calls" : "id:tool-call-group-details";
    await app.waitFor(rows + " >> text:Shell");
    if (platform === "macos") await app.hover("text:Here's the plan for hardening the dispatcher:");
    same("shell", app.spanStyle(rows + " >> text:Shell"));
    same("shell target", app.spanStyle(rows + " >> text:bun test --watch"));
    app.dispose();
  });
}
