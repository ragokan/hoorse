// The chat outline rail: its ticks, previews, jumps and keys.
//   nsh test src/features/timeline/dev/timeline.outline.test.tsx
import { describe, expect, open, test } from "nsh/test";
import { warmUp } from "../../../testing/warm-up";
import { stripTicks } from "../outline/model";
import { openTimeline, inView } from "./test-support";

await warmUp("./Entry.tsx", { platform: "macos", width: 1100, height: 900 });
await warmUp("./MessagesRailEntry.tsx", { platform: "macos", width: 1100, height: 900 });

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
      // The ring is there with the focus, the preview a frame later: a loop that looked for that would tab past the control.
      for (let tab = 0; tab < 40 && app.count("id:chat-outline-focus") === 0; tab++) await app.keyboard.press("Tab");
      await app.waitFor("id:chat-outline-preview");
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
      // The chat settles at its end again after a resize, and a press in those first frames is lost.
      await app.wait(300);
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
