// Where the reader stays: disclosures, the restored reading position and a running command's output.
//   nsh test src/features/timeline/dev/timeline.reading.test.tsx
import { describe, expect, open, test } from "nsh/test";
import { warmUp } from "../../../testing/warm-up";
import { last, openTimeline, scrollUpTo } from "./test-support";

await warmUp("./Entry.tsx", { platform: "macos", width: 1100, height: 900 });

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

  async function withMissingReadingPosition(mode: "gone" | "error" | "slow") {
    const app = await open("./Entry.tsx", {
      platform: "macos",
      width: 1100,
      height: 900,
      storage: { "dev-restore-fixture": mode },
    });
    await app.press("id:nav-timeline");
    return app;
  }

  test("a chat whose kept row is gone opens at its end", async () => {
    const app = await withMissingReadingPosition("gone");
    await app.waitFor("id:agent-stream-list");
    await app.waitUntil(() => app.count("id:reading-restoration-overlay") === 0);
    expect(app.shows("text:Finish the loop conversion and run the whole suite.")).toBe(true);
  });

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
