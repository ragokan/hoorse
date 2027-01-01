// An opened tool group: virtualization, the phone's sheet, the summary's shimmer and wrapping, streaming into it.
//   nsh test src/features/session/dev/session.tool-group.test.tsx
import { describe, type App, expect, open, test } from "nsh/test";
import { fixtureIds } from "../../../core/fixtures";
import { warmUp } from "../../../testing/warm-up";
import { TIMELINE_FIXTURE_IDS } from "../../timeline/dev/fixture";

await warmUp("./Entry.tsx", { platform: "macos", width: 1280, height: 900 });

describe("session.tool-group.test", () => {
  const ROUTE_KEY = "@hoorse:dev/session-route";
  const FIXTURE_KEY = "@hoorse:dev/session-fixture";
  const GROUP_CALLS = "id:tool-call-group-details >> id:tool-call-badge-header";
  const SHEET_CALLS = "id:tool-call-group-sheet-calls >> id:tool-call-badge-header";

  // The phone sheet's panel is as tall as its largest snap point (95 %), and the part below its resting 60 % is hidden
  // below the visible bottom; the list pads its end by that hidden part, so its newest call ends 8 pt + that part
  // above the panel-sized viewport's bottom: 328 at 412x915, 288 at 384x800.
  const SHEET_BOTTOM_PADDING_915 = 8 + (Math.round(915 * 0.95) - Math.round(915 * 0.6));

  const SHEET_BOTTOM_PADDING_800 = 8 + (Math.round(800 * 0.95) - Math.round(800 * 0.6));
  const VIRTUAL = "id:tool-call-group-virtual-calls";

  /**
   * Waits for a quiescent state before a baseline: polls the work counters every 50 ms until four samples in a row match
   * (at most 100 polls), so a mount, scroll or deferred release (a shimmer's animation nodes) cannot land in the window.
   */
  async function settle(app: App) {
    let previous = app.workCounts();
    for (let attempts = 0, quiet = 0; attempts < 100 && quiet < 4; attempts++) {
      await app.wait(50);
      const current = app.workCounts();
      const same =
        current.ops === previous.ops &&
        current.commits === previous.commits &&
        current.mountItems === previous.mountItems &&
        current.layouts === previous.layouts &&
        current.textMeasures === previous.textMeasures;
      quiet = same ? quiet + 1 : 0;
      previous = current;
    }
  }

  const storage = { [ROUTE_KEY]: TIMELINE_FIXTURE_IDS.toolGroup, [FIXTURE_KEY]: JSON.stringify({ toolGroup: true }) };

  /** The newest call (the last one mounted) ends at the bottom of its viewport, `bottomInset` above it at most. */
  function newestAtEnd(app: App, viewport: string, calls: string, bottomInset: number) {
    const view = app.layout(viewport);
    const newest = app.count(calls) > 0 ? app.layout(`${calls} >> nth=${app.count(calls) - 1}`) : undefined;
    if (!view || !newest) return false;
    return Math.abs(newest.y + newest.height - (view.y + view.height - bottomInset)) <= 2;
  }

  test("an opened group of 500 calls opens at the newest", async () => {
    const app = await open("./Entry.tsx", { clock: {}, platform: "macos", width: 1280, height: 900, storage });
    await app.waitFor("id:session-composer");
    await app.press("id:tool-call-group >> id:tool-call-badge-header");
    await app.waitFor("id:tool-call-group-details");
    await app.waitUntil(() => newestAtEnd(app, "id:tool-call-group-details", GROUP_CALLS, 0));
    // The group mounts only the rows near its viewport, not all 500 calls.
    expect(app.count(GROUP_CALLS)).toBeLessThan(100);
    app.dispose();
  });

  test("on a phone, the group's sheet mounts the calls near its viewport and opens at the newest", async () => {
    const app = await open("./Entry.tsx", { clock: {}, platform: "macos", width: 412, height: 915, storage });
    await app.waitFor("id:session-composer");
    await app.press("id:tool-call-group >> id:tool-call-badge-header");
    await app.waitFor("id:tool-call-group-sheet-calls");
    await app.waitUntil(() => app.count(SHEET_CALLS) > 0);
    console.log("SHEET_ROWS_MOUNTED", app.count(SHEET_CALLS));
    expect(app.count(SHEET_CALLS)).toBeLessThan(100);
    await app.waitUntil(() => newestAtEnd(app, "id:tool-call-group-sheet-calls", SHEET_CALLS, SHEET_BOTTOM_PADDING_915));
    app.dispose();
  });

  test("on a phone, a turn streaming into an opened group keeps its sheet and its place in it, reasoning parts and tool calls alike", async () => {
    // A group's host takes the kind of its latest call, and its sheet lives in that row: each streamed event, and each
    // switch between a reasoning part and a tool call, rebuilt the row, so the sheet slid in again (a flicker) and its
    // calls came back at the newest, wherever the reader had scrolled to.
    using app = await open("./Entry.tsx", { clock: {}, platform: "android", width: 384, height: 800, safeArea: { top: 24, bottom: 24 }, storage: { [ROUTE_KEY]: fixtureIds.idle } });
    await app.waitFor("id:session-composer");
    const work = (op: string, extra: object = {}) => app.host.send("dev.session-work", { sessionID: fixtureIds.idle, op, ...extra });
    await work("begin");
    await work("think", { text: "First thought." });
    for (let call = 0; call < 20; call++) await work("tool", { text: `cat file-${call}` });
    await app.press("id:tool-call-group >> id:tool-call-badge-header");
    await app.waitFor("id:tool-call-group-sheet-calls");
    await app.waitUntil(() => newestAtEnd(app, "id:tool-call-group-sheet-calls", SHEET_CALLS, SHEET_BOTTOM_PADDING_800));
    // The reader scrolls up to the first call.
    const first = `${SHEET_CALLS} >> nth=0`;
    await app.scroll("id:tool-call-group-sheet-calls", -10_000);
    await app.waitUntil(() => app.accessibility(first)?.label === "Thinking");
    const top = () => app.layout(first)!.y - app.layout("id:tool-call-group-sheet-calls")!.y;
    const atTop = top();
    for (const [step, label] of [
      [{ op: "tool", text: "cat last" }, "Thought 1 time and ran 21 commands"],
      [{ op: "think", text: "Second thought." }, "Thought 2 times and ran 21 commands"],
      [{ op: "tool", text: "cat more" }, "Thought 2 times and ran 22 commands"],
    ] as const) {
      await work(step.op, { text: step.text });
      await app.waitUntil(() => app.texts().includes(label));
      expect(app.shows("id:tool-call-group-sheet")).toBe(true);
      expect(app.accessibility(first)?.label).toBe("Thinking");
      expect(Math.abs(top() - atTop)).toBeLessThan(2);
    }
  });

  test("on a phone, an event streaming into an opened group costs the same however many calls its sheet holds", async () => {
    // Every event made a new object of every call in the running turn, so each open row did its work again: a sheet of 40
    // calls cost four times one of 10 for each streamed step. Only the call that changed does work now.
    const costOfOneStep = async (calls: number) => {
      using app = await open("./Entry.tsx", { clock: {}, platform: "android", width: 384, height: 800, safeArea: { top: 24, bottom: 24 }, storage: { [ROUTE_KEY]: fixtureIds.idle } });
      await app.waitFor("id:session-composer");
      const work = (op: string, extra: object = {}) => app.host.send("dev.session-work", { sessionID: fixtureIds.idle, op, ...extra });
      await work("begin");
      await work("think", { text: "First thought." });
      // One host event carries the setup batch: one shimmer layout for the group, not one per call (each
      // earlier event left animation nodes whose GC release commit could land inside the measured window).
      await work("tools", { texts: Array.from({ length: calls }, (_, call) => `cat file-${call}`) });
      await app.press("id:tool-call-group >> id:tool-call-badge-header");
      await app.waitFor("id:tool-call-group-sheet-calls");
      // Measure only in a quiescent state (settle), and read the delta after the host event resolves (once the app
      // is quiet) instead of a fixed wall-clock window.
      await settle(app);
      const before = app.workCounts();
      await work("tool", { text: "cat last" });
      await app.waitUntil(() => app.texts().includes(`Thought 1 time and ran ${calls + 1} commands`));
      const after = app.workCounts();
      return { mountItems: after.mountItems - before.mountItems, ops: after.ops - before.ops };
    };
    const small = await costOfOneStep(10);
    const large = await costOfOneStep(40);
    console.log(`COUNTERS 10 calls ${JSON.stringify(small)}; 40 calls ${JSON.stringify(large)}`);
    expect(large.mountItems).toBeLessThan(small.mountItems * 1.5);
    expect(large.ops).toBeLessThan(small.ops * 1.5);
  });

  // A live group's summary keeps one shimmer: it shows while a call runs, hides between calls and costs the same for each call.
  // Every call that started built the shimmer anew (two copies of the label, nine animation channels and their math nodes:
  // about 130 mount items) and dropped it when the call ended; now one stays mounted through the live group, hidden until a call
  // runs, and goes with the turn. Its track follows the label as it grows, without a restart.
  for (const [platform, width, height] of [["macos", 1280, 900], ["android", 384, 800]] as const) {
    test(`a live group's summary keeps one shimmer through its calls, shown while one runs and gone with the turn (${platform} ${width})`, async () => {
      using app = await open("./Entry.tsx", { clock: {}, platform, width, height, safeArea: { top: 24, bottom: 24 }, storage: { [ROUTE_KEY]: fixtureIds.idle } });
      await app.waitFor("id:session-composer");
      const work = (op: string, extra: object = {}) => app.host.send("dev.session-work", { sessionID: fixtureIds.idle, op, ...extra });
      await work("begin");
      await work("think", { text: "First thought." });
      await settle(app);
      const shimmer = () => app.viewStyle("id:tool-shimmer")?.opacity;
      const starts: number[] = [];
      const seen: unknown[] = [];
      for (let call = 0; call < 5; call++) {
        const before = app.workCounts();
        await work("toolrun", { text: `sleep ${call}` });
        await app.waitUntil(() => app.texts().includes(`Thought 1 time and ran ${call + 1} ${call === 0 ? "command" : "commands"}`));
        await settle(app);
        starts.push(app.workCounts().mountItems - before.mountItems);
        seen.push(shimmer());
        await work("toolok");
        await settle(app);
        seen.push(shimmer());
      }
      // The median call: a deferred release of animation nodes lands in some steps.
      const median = [...starts].sort((a, b) => a - b)[2]!;
      console.log(`SHIMMER_COUNTERS ${platform} starts ${JSON.stringify(starts)} median ${median} opacity ${JSON.stringify(seen)}`);
      expect(median).toBeLessThanOrEqual(90);
      // It shows (opacity 1) while a call runs and hides (0) once none does.
      expect(seen).toEqual(Array.from({ length: 5 }, () => [1, 0]).flat());
      expect(app.count("id:tool-shimmer")).toBe(1);
      // Calls running together grow the label under a showing shimmer: no new one, and a few ops for the new call, not a mount.
      await work("toolrun", { text: "sleep a" });
      await work("toolrun", { text: "sleep b" });
      await app.waitUntil(() => app.texts().includes("Thought 1 time and ran 7 commands"));
      await settle(app);
      expect(app.count("id:tool-shimmer")).toBe(1);
      expect(shimmer()).toBe(1);
      const growing = app.workCounts();
      await work("toolrun", { text: "sleep c" });
      await app.waitUntil(() => app.texts().includes("Thought 1 time and ran 8 commands"));
      await settle(app);
      expect(app.workCounts().mountItems - growing.mountItems).toBeLessThanOrEqual(90);
      for (let call = 0; call < 3; call++) await work("toolok");
      await settle(app);
      expect(shimmer()).toBe(0);
      // The turn ends: the group is sealed and its shimmer goes.
      await work("end");
      await app.waitUntil(() => app.count("id:tool-shimmer") === 0);
    }, 90_000);
  }

  // [platform, width, lines the long label takes]: a phone; the narrowest one (it would need a third line); a narrow Mac window; a wide one.
  for (const [platform, width, lines] of [["android", 384, 2], ["android", 280, 2], ["macos", 460, 2], ["macos", 1280, 1]] as const) {
    test(`a long summary wraps to a second line and cuts with an ellipsis only past it, its glyphs level with the first line (${platform} ${width})`, async () => {
      // The summary row held its label to one line and clipped it hard at the column's end (no ellipsis): "Thought 3 times,
      // used 3 other tools, sent messag" on a 384 dp phone. The row keeps its size for a short label, grows by a line for a long one.
      const GROUP = "id:tool-call-group";
      // The first match: a live turn's group keeps its hidden shimmer, a copy of the label, after the label itself.
      const LABEL = `${GROUP} >> text:/^Thought/ >> nth=0`;
      using app = await open("./Entry.tsx", { clock: {}, platform, width, height: 800, safeArea: { top: 24, bottom: 24 }, storage: { [ROUTE_KEY]: fixtureIds.idle } });
      await app.waitFor("id:session-composer");
      const work = (op: string, extra: object = {}) => app.host.send("dev.session-work", { sessionID: fixtureIds.idle, op, ...extra });
      await work("begin");
      await work("think", { text: "One." });
      await work("think", { text: "Two." });
      await app.waitFor(GROUP);
      await app.waitUntil(() => app.texts().includes("Thought 2 times"));
      const row = app.layout(GROUP)!.height;
      const line = app.layout(LABEL)!.height;
      await work("think", { text: "Three." });
      for (let call = 0; call < 4; call++) await work("tool", { text: `cat file-${call}` });
      for (let call = 0; call < 3; call++) await work("tool", { name: "mcp_demo_lookup", text: `lookup ${call}` });
      await app.waitUntil(() => app.texts().includes("Thought 3 times, ran 4 commands, and used 3 other tools"));
      await app.wait(400);
      const box = app.layout(GROUP)!;
      const text = app.layout(LABEL)!;
      // The label ends inside the row, takes its lines (cut at two), and the row grows by the extra lines only.
      expect(text.x + text.width).toBeLessThanOrEqual(box.x + box.width);
      expect(text.height).toBe(line * lines);
      expect(box.height).toBe(row + line * (lines - 1));
      for (const glyph of ["tool-summary-glyph", "tool-summary-chevron"]) {
        const mark = app.layout(`${GROUP} >> id:${glyph}`)!;
        expect(Math.abs(mark.y + mark.height / 2 - (text.y + line / 2))).toBeLessThanOrEqual(1);
      }
    });
  }

  test("on macOS, streaming into an opened inline group stays near base below 40 calls and bounded at and past 40", async () => {
    // Each streamed event re-ran the opened group's details: before, the list remounted all its rows
    // every step (1.4k-2.2k mountItems at 39-60 calls) and the first fix left 10-30 calls remounting
    // too (2.4k-8.4k). With the virtualized flag cached, every step costs about the base scroll's
    // ~300-360 mountItems, and a large group mounts only the rows around its viewport.
    const costOfSteps = async (calls: number, extra: number) => {
      using app = await open("./Entry.tsx", { clock: {}, platform: "macos", width: 1280, height: 900, storage: { [ROUTE_KEY]: fixtureIds.idle } });
      await app.waitFor("id:session-composer");
      const work = (op: string, more: object = {}) => app.host.send("dev.session-work", { sessionID: fixtureIds.idle, op, ...more });
      await work("begin");
      await work("think", { text: "First thought." });
      await work("tools", { texts: Array.from({ length: calls }, (_, call) => `cat file-${call}`) });
      await app.press("id:tool-call-group >> id:tool-call-badge-header");
      await app.waitFor("id:tool-call-group-details");
      await settle(app);
      const steps: { calls: number; mountItems: number; details: number; mounted: number; virtual: number }[] = [];
      for (let i = 0; i < extra; i++) {
        const before = app.workCounts();
        await work("tool", { text: `cat more-${i}` });
        const total = calls + i + 1;
        await app.waitUntil(() => app.texts().includes(`Thought 1 time and ran ${total} commands`));
        const after = app.workCounts();
        steps.push({
          calls: total,
          mountItems: after.mountItems - before.mountItems,
          details: app.count("id:tool-call-group-details"),
          mounted: app.count(GROUP_CALLS),
          virtual: app.count(VIRTUAL),
        });
        await settle(app);
      }
      return steps;
    };
    const ten = await costOfSteps(10, 2);
    const thirty = await costOfSteps(30, 2);
    const crossing = await costOfSteps(39, 3);
    const sixty = await costOfSteps(60, 2);
    console.log("INLINE_GROUP_COUNTERS " + JSON.stringify({ ten, thirty, crossing, sixty }));
    for (const step of [...ten, ...thirty]) {
      expect(step.mountItems).toBeLessThanOrEqual(500);
      expect(step.virtual).toBe(0);
    }
    for (const step of [...crossing, ...sixty]) {
      expect(step.mountItems).toBeLessThanOrEqual(600);
      expect(step.virtual).toBe(1);
    }
    for (const step of [...ten, ...thirty, ...crossing, ...sixty]) expect(step.details).toBe(1);
    expect(Math.max(...sixty.map((step) => step.mounted))).toBeLessThan(60);
  }, 120_000);

  test("on macOS, a group opened below 40 stays plain while streaming past 40 and virtualizes on the next open", async () => {
    using app = await open("./Entry.tsx", { clock: {}, platform: "macos", width: 1280, height: 900, storage: { [ROUTE_KEY]: fixtureIds.idle } });
    await app.waitFor("id:session-composer");
    const work = (op: string, more: object = {}) => app.host.send("dev.session-work", { sessionID: fixtureIds.idle, op, ...more });
    await work("begin");
    await work("think", { text: "First thought." });
    // 38 tool calls + the thought = 39 visible group calls: below the 40-call virtualization threshold.
    for (let call = 0; call < 38; call++) await work("tool", { text: `cat file-${call}` });
    await app.press("id:tool-call-group >> id:tool-call-badge-header");
    await app.waitFor("id:tool-call-group-details");
    await app.wait(800);
    expect(app.count(VIRTUAL)).toBe(0);
    const steps: { commands: number; mountItems: number; mounted: number; details: number; virtual: number }[] = [];
    for (let commands = 39; commands <= 44; commands++) {
      const before = app.workCounts();
      await work("tool", { text: `cat more-${commands}` });
      await app.waitUntil(() => app.texts().includes(`Thought 1 time and ran ${commands} commands`));
      await app.wait(600);
      const after = app.workCounts();
      steps.push({
        commands,
        mountItems: after.mountItems - before.mountItems,
        mounted: app.count(GROUP_CALLS),
        details: app.count("id:tool-call-group-details"),
        virtual: app.count(VIRTUAL),
      });
    }
    console.log("INLINE_GROUP_LATCH " + JSON.stringify(steps));
    // Stays a plain scroll view: all 39..45 calls stay mounted, no virtual list appears, each step is near base.
    for (const step of steps) {
      expect(step.mountItems).toBeLessThanOrEqual(500);
      expect(step.virtual).toBe(0);
      expect(step.details).toBe(1);
      expect(step.mounted).toBe(step.commands + 1);
    }
    // Closed and re-opened at 45 visible calls: now it virtualizes.
    const header = "id:tool-call-group >> id:tool-call-badge-header >> nth=0";
    await app.press(header);
    await app.waitFor("id:tool-call-group-details", { state: "gone" });
    await app.press(header);
    await app.waitFor(VIRTUAL);
    expect(app.count("id:tool-call-group-details")).toBe(1);
  }, 120_000);
});
