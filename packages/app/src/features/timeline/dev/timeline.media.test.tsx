// The timeline's images and files: galleries, the lightbox, long prompts and notices, turn stats and copy.
//   nsh test src/features/timeline/dev/timeline.media.test.tsx
import { describe, expect, open, test } from "nsh/test";
import { warmUp } from "../../../testing/warm-up";
import { last, openTimeline, scrollUpTo, textOf } from "./test-support";

await warmUp("./Entry.tsx", { platform: "macos", width: 1100, height: 900 });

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
