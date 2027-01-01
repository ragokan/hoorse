// Merged from several smaller test files: each former file keeps its tests under its own describe.
// Run: nsh test src/features/timeline/dev/timeline.entry-c.test.tsx
import { describe, expect, open, test } from "nsh/test";
import { warmUp } from "../../../testing/warm-up";
import { stripTicks } from "../outline/model";
import { last, openTimeline, scrollUpTo, textOf, inView } from "./test-support";

await warmUp("./Entry.tsx", { platform: "macos", width: 1100, height: 900 });
await warmUp("./MessagesRailEntry.tsx", { platform: "macos", width: 1100, height: 900 });

describe("timeline.disclosure.test", () => {
  type App = Awaited<ReturnType<typeof open>>;

  async function openPage(id: string, readyText: string, pauseDisclosure = false, manualClock = false): Promise<App> {
    const app = await open("./Entry.tsx", {
      platform: "macos",
      width: 1100,
      height: 900,
      storage: pauseDisclosure ? { "dev-disclosure-fixture": "true" } : undefined,
      clock: manualClock ? {} : undefined,
    });
    await app.press(`id:nav-${id}`);
    await app.waitFor("id:agent-stream-list");
    await app.waitFor(`text:${readyText}`);
    return app;
  }

  const near = (a: number, b: number) => Math.abs(a - b) <= 2;

  test("a scroll during a disclosure hold takes over the viewport", async () => {
    const prompt = "Finish the loop conversion and run the whole suite.";
    const app = await openPage("timeline", prompt, true);
    const text = `text:${prompt}`;
    const initial = app.layout(text)!.y;
    await app.press("id:dev-disclosure-hold");
    await app.waitFor("text:Disclosure applied");
    await app.scroll("id:agent-stream-list", -80);
    await app.waitUntil(() => app.layout(text)!.y > initial + 20);
    const dragged = app.layout(text)!.y;
    await app.press("id:dev-disclosure-measured");
    await app.wait(180);
    expect(near(app.layout(text)!.y, dragged)).toBe(true);
  });

  test("expanding a tool call at the foot keeps its header in place", async () => {
    // A manual clock: the hold gives a stalled measurement 120 ms (agent-stream-view.tsx), which is the app's time, not
    // how fast this machine runs.
    const app = await openPage("timeline", "Finish the loop conversion and run the whole suite.", false, true);
    const header = last(app, "id:tool-call-badge-header");
    const before = app.layout(header)!;
    const details = app.count("id:tool-call-badge-details");
    await app.press(header);
    await app.waitUntil(() => app.count("id:tool-call-badge-details") === details + 1);
    await app.waitUntil(() => near(app.layout(header)!.y, before.y));
    expect(near(app.layout(header)!.y, before.y)).toBe(true);
  });

  test("a long message's Show more stays in place as the text above it grows", async () => {
    const app = await openPage("media", "Write the changelog entry.");
    // The long prompt stands above the newest turns: scroll up to its toggle.
    for (let i = 0; i < 30 && app.count("id:user-message-preview-toggle") === 0; i++) {
      try {
        await app.scroll("id:agent-stream-list", -600);
      } catch {
        break;
      }
    }
    await app.waitFor("id:user-message-preview-toggle");
    const toggle = last(app, "id:user-message-preview-toggle");
    const before = app.layout(toggle)!;
    await app.press(toggle);
    await app.waitUntil(() => near(app.layout(toggle)!.y + app.layout(toggle)!.height, before.y + before.height));
    const after = app.layout(toggle)!;
    expect(near(after.y + after.height, before.y + before.height)).toBe(true);
  });
});

describe("timeline.reading-position.test", () => {
  const timeline = () => openTimeline("timeline", "Finish the loop conversion and run the whole suite.");

  const MARK = "Convert the recursion into a loop.";

  test("returning to a chat restores where the reader stopped", async () => {
    const app = await timeline();
    await scrollUpTo(app, MARK, 30);
    expect(app.shows(`text:${MARK}`)).toBe(true);
    // Switch away and back: the stream remounts.
    await app.press("id:nav-markdown");
    await app.waitFor("id:page-markdown");
    await app.press("id:nav-timeline");
    await app.waitFor("id:agent-stream-list");
    // No scrolling: the restore loads the older pages and places the row.
    await app.waitUntil(() => app.count("id:reading-restoration-overlay") === 0 && app.shows(`text:${MARK}`));
  });

  test("a chat left at its end opens at its end", async () => {
    const app = await timeline();
    await app.press("id:nav-markdown");
    await app.waitFor("id:page-markdown");
    await app.press("id:nav-timeline");
    await app.waitFor("id:agent-stream-list");
    await app.waitFor("text:Finish the loop conversion and run the whole suite.");
    await app.waitUntil(() => app.count("id:reading-restoration-overlay") === 0);
    expect(app.shows("text:Finish the loop conversion and run the whole suite.")).toBe(true);
  });

  async function withMissingReadingPosition(mode: "error" | "slow") {
    const app = await open("./Entry.tsx", {
      platform: "macos",
      width: 1100,
      height: 900,
      storage: { "dev-restore-fixture": mode },
    });
    await app.press("id:nav-timeline");
    return app;
  }

  test("a history error releases the reading restoration overlay", async () => {
    const app = await withMissingReadingPosition("error");
    await app.waitFor("id:agent-stream-list");
    await app.waitUntil(() => app.count("id:reading-restoration-overlay") === 0, { timeout: 600 });
  });

  test("opening Find cancels a restore that is waiting for history", async () => {
    const app = await withMissingReadingPosition("slow");
    await app.waitFor("id:reading-restoration-overlay");
    await app.keyboard.press("mod+f");
    await app.waitUntil(() => app.count("id:reading-restoration-overlay") === 0, { timeout: 600 });
    await app.waitFor("id:chat-find");
  });
});

describe("timeline.live-shell.test", () => {
  type App = Awaited<ReturnType<typeof open>>;

  async function shellPage(): Promise<App> {
    const app = await open("./Entry.tsx", { platform: "macos", width: 1100, height: 900 });
    await app.press("id:nav-shell");
    await app.waitFor("text:Run the tests in watch mode.");
    await app.waitFor("id:tool-call-badge-header");
    return app;
  }

  function showsText(app: App, part: string) {
    return app.texts().some((text) => text.includes(part));
  }

  /** How far the output's text runs past the details' bottom edge (about 0 when its newest line shows). */
  function belowEnd(app: App, line: string) {
    const viewport = app.layout("id:tool-call-details")!;
    const output = app.texts().find((text) => text.includes(line))!;
    const text = app.layout(`text:${output}`)!;
    return { below: text.y + text.height - (viewport.y + viewport.height), above: viewport.y - text.y };
  }

  test("a running command's details show its output so far and its new lines", async () => {
    const app = await shellPage();
    await app.press("id:tool-call-badge-header");
    await app.waitFor("id:tool-call-details");
    await app.waitUntil(() => showsText(app, "backoff.test.ts: 4 pass"));
    await app.press("id:dev-shell-append");
    await app.waitUntil(() => showsText(app, "jitter.test.ts: line 1"), { timeout: 5_000 });
    expect(showsText(app, "backoff.test.ts: 4 pass")).toBe(true);
  });

  test("the details follow the newest line unless scrolled up, and follow again at the end", async () => {
    const app = await shellPage();
    await app.press("id:tool-call-badge-header");
    await app.waitFor("id:tool-call-details");
    await app.waitUntil(() => showsText(app, "backoff.test.ts: 4 pass"));
    await app.press("id:dev-shell-flood");
    await app.waitUntil(() => showsText(app, "jitter.test.ts: line 40"), { timeout: 5_000 });
    await app.wait(300);
    // At the end: the newest line shows (its text ends within the details' 24 pt of bottom padding).
    const following = belowEnd(app, "line 40");
    expect(following.below).toBeLessThanOrEqual(0);
    expect(following.below).toBeGreaterThan(-40);
    // Scrolled up: new lines leave the reader where they were (the details aren't rebuilt by a read).
    await app.scroll("id:tool-call-details", -200);
    await app.wait(100);
    const reading = belowEnd(app, "line 40");
    expect(reading.below).toBeGreaterThan(100);
    await app.press("id:dev-shell-flood");
    await app.waitUntil(() => showsText(app, "jitter.test.ts: line 80"), { timeout: 5_000 });
    await app.wait(300);
    const stayed = belowEnd(app, "line 80");
    expect(Math.abs(stayed.above - reading.above)).toBeLessThan(2);
    expect(stayed.below).toBeGreaterThan(reading.below);
    // Back at the end, it follows again.
    await app.scroll("id:tool-call-details", 100_000);
    await app.wait(100);
    await app.press("id:dev-shell-flood");
    await app.waitUntil(() => showsText(app, "jitter.test.ts: line 120"), { timeout: 5_000 });
    await app.wait(300);
    const again = belowEnd(app, "line 120");
    expect(again.below).toBeLessThanOrEqual(0);
    expect(again.below).toBeGreaterThan(-40);
  });
});

describe("timeline.media.test", () => {
  const MEDIA_LAST_PROMPT = "Write the changelog entry.";
  /** The first turn's gallery (the last reply has one too). */
  const SHOTS = "id:tool-image-gallery >> nth=0";
  const LONG_PROMPT = "/^Here is everything I found about the retry storm last night/";

  test("a tool's screenshots show as uniform tiles in a row, the missing one marked", async () => {
    const app = await openTimeline("media", MEDIA_LAST_PROMPT);
    await scrollUpTo(app, "Capture the dashboard screenshots and check the jitter chart.");
    await app.waitFor("id:tool-image-gallery");
    expect(app.count(`${SHOTS} >> id:tool-image-tile`)).toBe(3);
    expect(app.count(`${SHOTS} >> id:tool-image-unavailable`)).toBe(1);
    await app.waitUntil(() => app.count(`${SHOTS} >> id:tool-image-thumbnail`) === 3);
    // Every tile is 132 × 88 whatever its image's shape (cropped to fill), 8 apart on one row.
    const wide = app.layout("label:Open dashboard.png")!;
    const tall = app.layout("label:Open mobile.png")!;
    const missing = app.layout(`${SHOTS} >> id:tool-image-unavailable`)!;
    const near = (value: number, expected: number) => Math.abs(value - expected) <= 0.5;
    for (const tile of [wide, tall, missing]) expect([tile.width, tile.height].every((side, i) => near(side, i ? 88 : 132))).toBe(true);
    expect(near(tall.y, wide.y)).toBe(true);
    expect(near(tall.x - (wide.x + wide.width), 8)).toBe(true);
  });

  test("a stored original opens from the host; one the host refuses as too large says so", async () => {
    const app = await openTimeline("media", MEDIA_LAST_PROMPT);
    // The last reply's two `media:` originals. Only the smaller one can load in a tile.
    await app.waitUntil(() => app.count("label:Open release.png") === 1 && app.count("label:Open capture.png") === 1);
    await app.waitFor("label:Open release.png >> id:tool-image-thumbnail");
    await app.press("label:Open release.png");
    await app.waitFor("id:attachment-lightbox-image");
    expect(textOf(app, "id:attachment-lightbox-page")).toBe("1 / 2");
    await app.keyboard.press("right");
    await app.waitUntil(() => textOf(app, "id:attachment-lightbox-page") === "2 / 2");
    // A 413 from `experimental.media.get` (core's `isTooLargeError`).
    await app.waitFor("text:Image is too large to open");
    expect(app.count("id:attachment-lightbox-image")).toBe(0);
    await app.keyboard.press("escape");
    await app.waitUntil(() => app.count("id:attachment-lightbox-page") === 0);
  });

  test("a tile opens the lightbox, which pages with the arrow keys and closes on Escape", async () => {
    const app = await openTimeline("media", MEDIA_LAST_PROMPT);
    await scrollUpTo(app, "Capture the dashboard screenshots and check the jitter chart.");
    await app.waitUntil(() => app.count(`${SHOTS} >> id:tool-image-thumbnail`) === 3);
    await app.press("label:Open dashboard.png");
    await app.waitFor("id:attachment-lightbox-page");
    expect(textOf(app, "id:attachment-lightbox-page")).toBe("1 / 4");
    await app.waitFor("id:attachment-lightbox-image");
    await app.keyboard.press("right");
    await app.waitUntil(() => textOf(app, "id:attachment-lightbox-page") === "2 / 4");
    await app.keyboard.press("right");
    await app.keyboard.press("right");
    await app.waitUntil(() => textOf(app, "id:attachment-lightbox-page") === "4 / 4");
    // The fourth is the image the tool couldn't keep.
    await app.waitFor("text:Couldn't load image");
    await app.keyboard.press("right");
    expect(textOf(app, "id:attachment-lightbox-page")).toBe("4 / 4");
    await app.keyboard.press("left");
    await app.waitUntil(() => textOf(app, "id:attachment-lightbox-page") === "3 / 4");
    await app.keyboard.press("escape");
    await app.waitUntil(() => app.count("id:attachment-lightbox-page") === 0);
  });

  test("the lightbox's toolbar pages and closes it", async () => {
    const app = await openTimeline("media", MEDIA_LAST_PROMPT);
    await scrollUpTo(app, "Capture the dashboard screenshots and check the jitter chart.");
    await app.waitUntil(() => app.count(`${SHOTS} >> id:tool-image-thumbnail`) === 3);
    await app.press("label:Open mobile.png");
    await app.waitUntil(() => textOf(app, "id:attachment-lightbox-page") === "2 / 4");
    await app.hover("id:attachment-lightbox");
    // A lightbox action takes the 40 pt overlay frame (22 pt glyph) on the pointer layout.
    const zoomIn = app.layout("id:attachment-lightbox-zoom-in")!;
    expect([zoomIn.width, zoomIn.height]).toEqual([40, 40]);
    await app.press("label:Previous image");
    await app.waitUntil(() => textOf(app, "id:attachment-lightbox-page") === "1 / 4");
    expect(app.count("label:Previous image")).toBe(0);
    // Each page is a new viewport, its toolbar shown once the pointer moves over it.
    await app.hover("id:attachment-lightbox");
    await app.press("label:Next image");
    await app.waitUntil(() => textOf(app, "id:attachment-lightbox-page") === "2 / 4");
    await app.hover("id:attachment-lightbox");
    await app.press("label:Close image");
    await app.waitUntil(() => app.count("id:attachment-lightbox-overlay") === 0);
  });

  test("a user message's image opens alone in the lightbox", async () => {
    const app = await openTimeline("timeline", "Finish the loop conversion and run the whole suite.");
    await scrollUpTo(app, "Try again, and also add a metrics counter for retries. The dashboard sketch is attached.");
    await app.press("id:user-message-image");
    await app.waitFor("id:attachment-lightbox-overlay");
    expect(app.count("id:attachment-lightbox-page")).toBe(0);
    // The viewport covers the backdrop: a tap beside the image lands on its canvas (onPressOutsideContent).
    await app.press("id:attachment-lightbox-canvas", { position: { x: 4, y: 4 } });
    await app.waitUntil(() => app.count("id:attachment-lightbox-overlay") === 0);
  });

  test("a long prompt is clipped with Show more, which opens and closes it", async () => {
    const app = await openTimeline("media", MEDIA_LAST_PROMPT);
    await scrollUpTo(app, LONG_PROMPT);
    await app.waitFor("text:Show more");
    const row = app.layout("id:user-message >> nth=0")!;
    const text = app.layout(`text:${LONG_PROMPT}`)!;
    // Pasted JSON must wrap inside the rightmost 78% of the row.
    expect(text.x).toBeGreaterThanOrEqual(row.x + row.width * 0.22 - 1);
    expect(text.x + text.width).toBeLessThanOrEqual(row.x + row.width + 1);
    // The visible frame is still the label's line (its natural line at the Mac's `compact` step); its press slop grows downward.
    expect(app.layout("id:user-message-preview-toggle")!.height).toBe(app.layout("id:user-message-preview-toggle >> text:Show more")!.height);
    // Clipped to the preview's 240 points: the toggle sits under the clip, not under the whole text.
    const clipped = app.layout("id:user-message-preview-toggle")!.y - text.y;
    expect(text.height).toBeGreaterThan(240);
    expect(clipped).toBeLessThan(text.height);
    await app.press("text:Show more");
    await app.waitFor("text:Show less");
    // Open, the toggle sits under the whole text.
    const open = app.layout("id:user-message-preview-toggle")!.y - app.layout(`text:${LONG_PROMPT}`)!.y;
    expect(open).toBeGreaterThanOrEqual(text.height);
    await app.press("text:Show less");
    await app.waitFor("text:Show more");
  });

  test("a long sub-agent notice opens to its whole text and closes", async () => {
    const app = await openTimeline("media", MEDIA_LAST_PROMPT);
    await scrollUpTo(app, "Audit retry paths");
    const whole = "text:/Recommendation: share one backoff helper/";
    expect(app.shows(whole)).toBe(false);
    await app.press("id:agent-message-toggle");
    await app.waitFor(whole);
    await app.press("id:agent-message-toggle");
    await app.waitUntil(() => !app.shows(whole));
  });

  test("Copy turn writes the reply as Markdown and as HTML", async () => {
    const app = await openTimeline("media", MEDIA_LAST_PROMPT);
    await scrollUpTo(app, "/^Here are the dashboard screenshots/");
    await app.press("id:turn-copy-button >> nth=0");
    await app.waitUntil(() => app.clipboardItem() !== null);
    const item = app.clipboardItem()!;
    expect(item.text.startsWith("Here are the dashboard screenshots.")).toBe(true);
    expect(item.text).toContain("```ts");
    expect(item.html?.startsWith('<meta charset="utf-8"><p>Here are the dashboard screenshots.')).toBe(true);
    expect(item.html).toContain('<pre><code class="language-ts">const delay = backoff(attempt) + jitter();');
  });

  test("the turn stats show on hover, and not while their popover is open", async () => {
    const app = await openTimeline("timeline", "Finish the loop conversion and run the whole suite.");
    await app.hover(last(app, "id:turn-stats-trigger"));
    await app.waitFor("id:turn-stats-hover");
    expect(app.count("id:turn-stats-content")).toBe(1);
    await app.press(last(app, "id:turn-stats-trigger"));
    await app.waitFor("id:turn-stats-popover");
    // The hover card closed: the stats show once, in the popover.
    await app.waitUntil(() => app.count("id:turn-stats-content") === 1);
  });

  test("a queued prompt stays out of the chat until it is delivered", async () => {
    const app = await openTimeline("queued", "Add jittered retries to the dispatcher.");
    expect(app.shows("Also add a test for the 30 s cap.")).toBe(false);
  });
});

describe("timeline.outline.test", () => {
  const MEDIA_LAST_PROMPT = "Write the changelog entry.";
  const FIRST_PROMPT = "Capture the dashboard screenshots and check the jitter chart.";

  test("the outline shows a tick per prompt and clears the column of it", async () => {
    const app = await openTimeline("media", MEDIA_LAST_PROMPT);
    await app.waitFor("id:chat-outline-rail");
    expect(app.count("id:chat-outline-pill")).toBe(6);
    const rail = app.layout("id:chat-outline-rail")!;
    const prompt = app.layout(`text:${MEDIA_LAST_PROMPT}`)!;
    expect(rail.x + rail.width).toBeLessThanOrEqual(prompt.x);
  });

  test("hovering a tick previews its prompt; pressing it jumps there", async () => {
    const app = await openTimeline("media", MEDIA_LAST_PROMPT);
    await app.waitFor("id:chat-outline-rail");
    const inChat = `id:agent-stream-list >> text:${FIRST_PROMPT}`;
    expect(inView(app, inChat)).toBe(false);
    await app.hover("id:chat-outline-pill >> nth=0");
    await app.waitFor("id:chat-outline-preview");
    // The preview is hidden from assistive technologies (the tick's own label says the prompt), and the headless
    // `accessibility()` skips such subtrees (NSH nightly, nsh-testing #4532/#4576): read what it draws.
    expect(app.shows(`id:chat-outline-preview >> text:${FIRST_PROMPT}`)).toBe(true);
    await app.press("id:chat-outline-pill >> nth=0");
    await app.waitUntil(() => inView(app, inChat));
  });

  test("a prompt partly scrolled off the top still marks its tick", async () => {
    const app = await openTimeline("media", MEDIA_LAST_PROMPT);
    await app.waitFor("id:chat-outline-rail");
    const inChat = "id:agent-stream-list >> text:/^Here is everything I found about the retry storm last night/";
    await app.press("id:chat-outline-pill >> nth=1");
    await app.waitFor(inChat);
    await app.wait(300);
    // At rest the second tick is the active one: its pill is the wider resting pill (18).
    const rest = [0, 1, 2].map((index) => app.layout(`id:chat-outline-pill >> nth=${index}`)!.width);
    expect(rest[1]).toBeGreaterThan(rest[2]!);
    // Nudge toward the newer messages until the prompt's row is half off the list's top edge:
    // its top is still above the rail's reading line, a quarter down the viewport, so its tick holds.
    const partlyOff = () => {
      const view = app.layout(inChat);
      const list = app.layout("id:agent-stream-list");
      return !!view && !!list && view.height > 0 && view.y < list.y && view.y + view.height > list.y;
    };
    for (let i = 0; i < 80 && !partlyOff(); i++) {
      try {
        await app.scroll("id:agent-stream-list", 8);
      } catch {
        break;
      }
    }
    expect(partlyOff()).toBe(true);
    await app.wait(400);
    const pill = (index: number) => app.layout(`id:chat-outline-pill >> nth=${index}`)!.width;
    expect(pill(1)).toBeGreaterThan(pill(0));
    expect(pill(1)).toBeGreaterThan(pill(2));
  });

  test("the tick follows the prompt at the reading line, a nudge at a time", async () => {
    const app = await openTimeline("media", MEDIA_LAST_PROMPT);
    await app.waitFor("id:chat-outline-rail");
    const promptText = "text:/^Here is everything I found about the retry storm last night/";
    await app.press("id:chat-outline-pill >> nth=1");
    await app.waitFor(`id:agent-stream-list >> ${promptText}`);
    await app.wait(400);
    const pills = app.count("id:chat-outline-pill");
    const active = () => {
      const widths = Array.from({ length: pills }, (_, i) => app.layout(`id:chat-outline-pill >> nth=${i}`)!.width);
      return widths.indexOf(Math.max(...widths));
    };
    const promptRow = () => {
      for (let i = 0; i < app.count("id:stream-row"); i++) {
        if (app.layout(`id:stream-row >> nth=${i} >> ${promptText}`)) return app.layout(`id:stream-row >> nth=${i}`)!;
      }
      return null;
    };
    const seen = new Set<number>();
    // Nudge toward older messages until the prompt's row top crosses the rail's reading line, a quarter down the
    // viewport: the tick is the prompt's while its top is at or above the line, the previous turn's after.
    for (let step = 0; step < 40; step++) {
      const row = promptRow();
      const list = app.layout("id:agent-stream-list")!;
      if (!row) break;
      const gap = row.y - list.y;
      const line = list.height * 0.25;
      if (Math.abs(gap - line) >= 2) {
        const index = active();
        seen.add(index);
        // gap: how far below the list's top edge the prompt's row starts (<= line: its top is at or above the line).
        expect({ step, gap, index }).toEqual({ step, gap, index: gap <= line ? 1 : 0 });
      }
      await app.scroll("id:agent-stream-list", -8);
      await app.wait(90);
    }
    expect([...seen].sort()).toEqual([0, 1]);
  }, 60_000);

  const railActive = (app: Awaited<ReturnType<typeof open>>) => {
    const ticks = app.count("id:chat-outline-pill");
    const widths = Array.from({ length: ticks }, (_, index) => app.layout(`id:chat-outline-pill >> nth=${index}`)?.width ?? 0);
    const widest = Math.max(...widths);
    return { ticks, active: widths.map((width, index) => (width === widest ? index : -1)).filter((index) => index >= 0) };
  };
  const waitRailActive = (app: Awaited<ReturnType<typeof open>>, index: number, ticks?: number) =>
    app.waitUntil(() => {
      const state = railActive(app);
      return state.active.length === 1 && state.active[0] === index && (ticks === undefined || state.ticks === ticks);
    });
  const withRailFixture = async (run: (app: Awaited<ReturnType<typeof open>>) => Promise<void>, turns = 40) => {
    const app = await open("./MessagesRailEntry.tsx", { platform: "macos", width: 1100, height: 900, storage: { "@hoorse:dev/rail-turns": String(turns) } });
    try {
      await app.waitFor("id:chat-outline-rail");
      await run(app);
    } finally {
      app.dispose();
    }
  };

  test("the rail marks the newest prompt at the bottom, the first at the top, and the prompt scrolled to", async () => {
    await withRailFixture(async (app) => {
      expect(railActive(app).ticks).toBe(40);
      // It opens at the bottom: the last prompt is current.
      await waitRailActive(app, 39);
      // Pressing the first tick jumps to the top: the first prompt is current.
      await app.press("id:chat-outline-pill >> nth=0");
      await waitRailActive(app, 0);
      for (let step = 0; step < 5; step++) {
        try {
          await app.scroll("id:agent-stream-list", -2000);
        } catch {
          break;
        }
        await app.wait(80);
      }
      await waitRailActive(app, 0);
      // The animated Scroll to bottom control reaches the end: the newest prompt is current there.
      await app.press("id:scroll-to-bottom-button");
      await app.wait(800);
      await waitRailActive(app, 39);
      // Jumping to a prompt inside the transcript marks its tick, over mixed row heights.
      await app.press("id:chat-outline-pill >> nth=19");
      await waitRailActive(app, 19);
      await app.press("id:chat-outline-pill >> nth=24");
      await waitRailActive(app, 24);
    });
  }, 60_000);

  // The tenth prompt is an automation wake (`msg_aut_*`), whose id sorts after every other prompt's: an id-order
  // scan for the current prompt stopped at it, so every reading position after it marked the ninth tick.
  test("a prompt that sorts out of order does not hold the tick back: the prompts after it mark their own", async () => {
    await withRailFixture(async (app) => {
      // The prompt before the automation prompt, the automation prompt itself and the ones below it: long turns, so
      // the reading line (a quarter down the list) is still inside the prompt that was jumped to.
      for (const index of [8, 9, 10, 14, 19, 24]) {
        await app.press(`id:chat-outline-pill >> nth=${index}`);
        try {
          await waitRailActive(app, index);
        } catch {
          throw new Error(`pressed tick ${index}: the rail marks ${JSON.stringify(railActive(app).active)}`);
        }
      }
      // Reading up from there moves the tick up through the prompts, not back to the ninth.
      await app.scroll("id:agent-stream-list", -150);
      await app.wait(200);
      expect([23, 24]).toContain(railActive(app).active[0]);
      await app.scroll("id:agent-stream-list", -450);
      await app.wait(200);
      const state = railActive(app);
      expect(state.active.length).toBe(1);
      expect(state.active[0]).toBeGreaterThanOrEqual(19);
      expect(state.active[0]).toBeLessThanOrEqual(24);
    });
  }, 60_000);

  // OpenCode 2.6.0 delivers an automation's prompt as a synthetic message, which the index reads apart from the user
  // prompts: it still has its own tick, previewed with the label the chat shows, and its reply marks it.
  test("an automation wake has its own tick, previewed with the chat's label", async () => {
    await withRailFixture(async (app) => {
      expect(railActive(app).ticks).toBe(40);
      await app.hover("id:chat-outline-pill >> nth=9");
      await app.waitFor("id:chat-outline-preview");
      expect(app.shows("id:chat-outline-preview >> text:/Automation: Retry audit/")).toBe(true);
      await app.press("id:chat-outline-pill >> nth=9");
      await waitRailActive(app, 9);
    });
  }, 60_000);

  const STRIP = "id:chat-outline-strip";
  test("past 100 prompts the ticks are one control: the pointer magnifies and previews the tick it is on, a press jumps", async () => {
    await withRailFixture(async (app) => {
      await app.waitUntil(() => app.accessibility(STRIP)?.value?.startsWith("180 of 180: ") === true);
      expect(app.accessibility(STRIP)).toMatchObject({ role: "adjustable", label: "Prompts" });
      expect(app.count("id:chat-outline-pill")).toBe(0);
      // The strip's middle is where tick 90 ends and 91 begins, of 4 pt each.
      await app.hover(STRIP);
      await app.waitFor("id:chat-outline-preview");
      expect(app.texts("id:chat-outline-preview")[0]).toMatch(/^\[#91\]/);
      await app.wait(300);
      const strip = app.layout(STRIP)!;
      const pills = app.count("id:chat-outline-pill");
      expect(pills).toBeLessThan(20);
      const drawn = Array.from({ length: pills }, (_, index) => app.layout(`id:chat-outline-pill >> nth=${index}`)!);
      expect(Math.max(...drawn.map((pill) => pill.width))).toBe(26);
      const grown = drawn.find((pill) => pill.width === 26)!;
      expect(Math.abs(grown.y + grown.height / 2 - (strip.y + (90.5 * strip.height) / 180))).toBeLessThanOrEqual(1);
      await app.press(STRIP);
      await app.waitUntil(() => app.accessibility(STRIP)?.value?.startsWith("91 of 180: ") === true);
      // Off the rail, every tick is back in the one drawing.
      await app.hover("id:agent-stream-list");
      await app.waitUntil(() => app.count("id:chat-outline-pill") === 0);
    }, 180);
  }, 60_000);

  test("past 100 prompts the arrow keys, Home and End move over the prompts and Return jumps", async () => {
    await withRailFixture(async (app) => {
      const value = () => app.accessibility(STRIP)?.value?.split(":")[0];
      await app.waitUntil(() => value() === "180 of 180");
      for (let tab = 0; tab < 40 && !app.shows("id:chat-outline-preview"); tab++) await app.keyboard.press("Tab");
      expect(app.texts("id:chat-outline-preview")[0]).toMatch(/^\[#180\]/);
      const steps: [string, number][] = [["ArrowUp", 179], ["ArrowUp", 178], ["ArrowDown", 179], ["Home", 1], ["ArrowUp", 1], ["ArrowDown", 2], ["End", 180], ["ArrowDown", 180], ["Home", 1]];
      for (const [key, prompt] of steps) {
        await app.keyboard.press(key);
        expect([key, value()]).toEqual([key, `${prompt} of 180`]);
      }
      await app.waitFor("id:chat-outline-preview >> text:/#01/");
      await app.keyboard.press("Enter");
      await app.waitUntil(() => !app.shows("id:chat-outline-preview"));
      // The chat is there: the control's value is the prompt being read, and the keys go on from it.
      await app.waitUntil(() => value() === "1 of 180");
      // It keeps the keyboard, and shows so; the other ticks around are at rest.
      await app.wait(300);
      const ring = app.layout("id:chat-outline-focus")!;
      expect(Math.abs(ring.y - app.layout(STRIP)!.y)).toBeLessThanOrEqual(1);
      await app.keyboard.press("ArrowDown");
      expect(value()).toBe("2 of 180");
      await app.keyboard.press("Tab");
      expect(app.count("id:chat-outline-focus")).toBe(0);
    }, 180);
  }, 60_000);

  test("a press on a drawn tick jumps to its prompt, with the ticks on uneven pixels", async () => {
    await withRailFixture(async (app) => {
      const value = () => app.accessibility(STRIP)?.value?.split(":")[0];
      await app.waitUntil(() => value() === "180 of 180");
      await app.setViewport(1100, 371);
      await app.waitUntil(() => app.layout(STRIP)!.height < 300);
      // 80% of the pane's height, in its middle.
      const ticks = stripTicks({ count: 180, slot: (0.8 * 371) / 180, top: 37.1, pixel: 1 });
      for (const index of [169, 166, 152, 149, 132]) {
        await app.press(STRIP, { position: { x: 10, y: ticks.middle(index) } });
        await app.waitUntil(() => value() === `${index + 1} of 180`);
      }
    }, 180);
  }, 60_000);

  test("streaming prompts at the pinned end keeps the newest tick current and adds one tick each", async () => {
    await withRailFixture(async (app) => {
      await waitRailActive(app, 39, 40);
      await app.host.send("stream-turn", "New prompt one: please add the missing test.");
      await app.waitFor("text:New prompt one: please add the missing test.");
      await waitRailActive(app, 40, 41);
      await app.host.send("stream-turn", "New prompt two: rename the helper to fullJitter.");
      await app.waitFor("text:New prompt two: rename the helper to fullJitter.");
      await waitRailActive(app, 41, 42);
    });
  }, 60_000);
});

describe("timeline.tool-result-files.test", () => {
  const page = () => openTimeline("media", "Write the changelog entry.");

  async function closeResultLightbox(app: Awaited<ReturnType<typeof page>>) {
    await app.waitFor("id:attachment-lightbox-image");
    await app.keyboard.press("escape");
    await app.waitUntil(() => app.count("id:attachment-lightbox-image") === 0);
  }

  test("inline and stored media: result images in the details open in the lightbox", async () => {
    const inline = await page();
    await scrollUpTo(inline, "Capture the dashboard screenshots and check the jitter chart.");
    await inline.waitFor("id:tool-image-gallery >> nth=0");
    // The screenshots call's badge stands just above its gallery.
    const gallery = inline.layout("id:tool-image-gallery >> nth=0")!;
    let header: string | null = null;
    for (let index = inline.count("id:tool-call-badge-header") - 1; index >= 0; index--) {
      const candidate = `id:tool-call-badge-header >> nth=${index}`;
      const box = inline.layout(candidate);
      if (box && !box.hidden && box.y < gallery.y) {
        header = candidate;
        break;
      }
    }
    expect(header).not.toBeNull();
    await inline.press(header!);
    await inline.waitUntil(() => inline.count("id:tool-result-file-image") >= 3);
    await inline.press("id:tool-result-file-image >> nth=0");
    await closeResultLightbox(inline);
    inline.dispose();

    const stored = await page();
    // The last turn's stored screenshot call stands at the bottom.
    await stored.press(last(stored, "id:tool-call-badge-header"));
    await stored.waitUntil(() => stored.count("id:tool-result-file-image") >= 1);
    await stored.press("id:tool-result-file-image >> nth=0");
    await closeResultLightbox(stored);
  });
});
