// Merged in a test consolidation: each former file keeps its tests under its own describe.
// Run: nsh test src/features/session/dev/session.entry-b.test.tsx
import { describe, type App, expect, open, test } from "nsh/test";
import { alertShown, alertTexts, cancelAlerts, confirmAlerts } from "../../../testing/alerts";
import { rowOf } from "../../files/dev/rows";
import { FOLDERS, fixtureIds } from "../../../core/fixtures";
import { warmUp } from "../../../testing/warm-up";
import { TIMELINE_FIXTURE_IDS } from "../../timeline/dev/fixture";

await warmUp("./Entry.tsx", { platform: "macos", width: 1280, height: 900 });
await warmUp("./OpenReadEntry.tsx", { platform: "macos", width: 1100, height: 760 });

describe("session.archive.test", () => {
  const ROUTE_KEY = "@hoorse:dev/session-route";
  const LAST_ROUTE_KEY = "@hoorse:app/last-route";

  function openRoute(route: string): Promise<App> {
    return open("./Entry.tsx", { clock: {}, platform: "macos", width: 1280, height: 900, storage: { [ROUTE_KEY]: route } });
  }

  const lastRoute = (app: App): Record<string, unknown> | null => {
    const raw = app.storage()[LAST_ROUTE_KEY];
    return raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
  };

  /** /exit from the slash list: archives the session at once (no work stops, no subagents). */
  async function exitFromComposer(app: App) {
    await app.waitFor("id:message-input");
    await app.type("id:message-input", "/ex");
    await app.waitFor("id:composer-autocomplete-option-exit");
    await app.press("id:composer-autocomplete-option-exit");
  }

  test("a session archived on screen is replaced by a new session in its project, which is remembered", async () => {
    const app = await openRoute(fixtureIds.idle);
    await app.waitFor("id:session-composer");
    await exitFromComposer(app);
    await app.waitFor("id:new-workspace-screen", { timeout: 10_000 });
    const last = lastRoute(app);
    expect(last?.kind).toBe("new");
    expect(last?.hostId).toBe("local");
    expect(last?.folder).toBe(FOLDERS.aurora);
    expect(String(last?.draftId)).toMatch(/^archive-/);
  });

  test("Cmd+Shift+A from the composer asks only when running work stops; cancel keeps the session, confirm archives it with its subagents", async () => {
    // The sidebar feature carries the archive action's registration; the session frame leaves it
    // off unless this storage key asks for it (see Entry.tsx).
    const app = await open("./Entry.tsx", {
      clock: {},
      platform: "macos",
      width: 1280,
      height: 900,
      storage: { [ROUTE_KEY]: fixtureIds.parent, "@hoorse:dev/session-sidebar": "1" },
    });
    await app.waitFor("id:session-composer");
    await app.waitFor("id:message-input");
    // The fixture's running child is what the question is for: the message asks about running work only.
    await app.type("id:message-input", "draft");
    cancelAlerts(app);
    await app.keyboard.press("mod+shift+a");
    await alertShown(app);
    const text = alertTexts(app).join(" ");
    expect(text).toContain("This stops the running work. Archive anyway?");
    expect(text).not.toContain("subagent");
    expect(app.shows("id:session-composer")).toBe(true);
    confirmAlerts(app);
    await app.keyboard.press("mod+shift+a");
    await alertShown(app);
    await app.waitFor("id:new-workspace-screen", { timeout: 10_000 });
  });

  test("archiving a session whose subagents all finished asks nothing and archives the whole tree", async () => {
    // The fixture's running child is active; finish it first by emitting its execution end as the host does.
    const app = await open("./Entry.tsx", {
      clock: {},
      platform: "macos",
      width: 1280,
      height: 900,
      storage: { [ROUTE_KEY]: fixtureIds.parent, "@hoorse:dev/session-sidebar": "1" },
    });
    await app.waitFor("id:session-composer");
    await app.host.send("dev.session-emit", {
      type: "session.execution.succeeded",
      data: { sessionID: fixtureIds.childRunning, reason: "user" },
    });
    await app.keyboard.press("mod+shift+a");
    await app.waitFor("id:new-workspace-screen", { timeout: 10_000 });
    expect(app.dialogs()).toHaveLength(0);
  });

  test("History's read-only open keeps the archived session and isn't remembered", async () => {
    const app = await openRoute(`archived:${fixtureIds.archived}`);
    await app.waitFor("id:agent-archived-callout", { timeout: 10_000 });
    expect(app.shows("This session is archived")).toBe(true);
    expect(app.count("id:session-composer")).toBe(0);
    expect(app.count("id:new-workspace-screen")).toBe(0);
    expect(lastRoute(app)?.sessionId).not.toBe(fixtureIds.archived);
  });

  test("Unarchive in a read-only open makes it the last session; a later archive leaves", async () => {
    const app = await openRoute(`archived:${fixtureIds.archived}`);
    await app.waitFor("id:agent-unarchive", { timeout: 10_000 });
    await app.press("id:agent-unarchive");
    await app.waitFor("id:session-composer", { timeout: 10_000 });
    expect(app.count("id:agent-archived-callout")).toBe(0);
    await app.waitUntil(() => lastRoute(app)?.sessionId === fixtureIds.archived);
    // Saved as the live session: a launch reopens it without `archived`.
    expect(lastRoute(app)).toEqual({ kind: "session", hostId: "local", sessionId: fixtureIds.archived });
    await exitFromComposer(app);
    await app.waitFor("id:new-workspace-screen", { timeout: 10_000 });
    expect(lastRoute(app)?.kind).toBe("new");
    expect(lastRoute(app)?.folder).toBe(FOLDERS.aurora);
  });

  test("a plain route to an already archived session leaves it for a new session in its project", async () => {
    // History, the sidebar and the Command Center open it read-only (`archived: true`); a plain route (a deep
    // link, a notification) is a live open, so the archive exit replaces it at once.
    const app = await openRoute(fixtureIds.archived);
    await app.waitFor("id:new-workspace-screen", { timeout: 10_000 });
    expect(app.count("id:agent-archived-callout")).toBe(0);
    expect(lastRoute(app)?.kind).toBe("new");
    expect(lastRoute(app)?.folder).toBe(FOLDERS.aurora);
  });

  test("an archived session whose project read fails waits with Retry instead of leaving folderless", async () => {
    const app = await open("./Entry.tsx", {
      clock: {},
      platform: "macos",
      width: 1280,
      height: 900,
      storage: {
        [ROUTE_KEY]: fixtureIds.archived,
        "@hoorse:dev/session-projects-fail": "1",
      },
    });
    await app.waitFor("id:archive-exit-pending", { timeout: 10_000 });
    await app.waitFor("id:agent-load-error-retry", { timeout: 10_000 });
    expect(app.texts().some((t) => t.includes("Failed to load session"))).toBe(true);
    expect(app.count("id:new-workspace-screen")).toBe(0);
    const reads = (value: string | undefined): number => {
      try {
        return (JSON.parse(value ?? "{}") as { reads?: number }).reads ?? 0;
      } catch {
        return 0;
      }
    };
    const before = reads(app.storage()["@hoorse:dev/session-projects-fail-record"]);
    await app.press("id:agent-load-error-retry");
    await app.waitUntil(() => reads(app.storage()["@hoorse:dev/session-projects-fail-record"]) > before, { timeout: 10_000 });
    // The read still fails (the probe's point): the pending screen stays, and does not navigate.
    expect(app.shows("id:archive-exit-pending")).toBe(true);
    expect(app.count("id:new-workspace-screen")).toBe(0);
    app.dispose();
  });

  test("a just-created empty chat stays on screen while its message reads temporarily return 404", async () => {
    const app = await openRoute("new");
    try {
      await app.waitFor("id:workspace-create-submit");
      await app.press("id:workspace-create-submit");
      await app.waitUntil(() => Number(app.storage()["@hoorse:dev/session-created-reads"]) >= 2);
      expect(app.shows("id:agent-not-found")).toBe(false);
      expect(app.shows("id:session-composer")).toBe(true);
      await app.host.send("dev.session-created-catch-up", null);
      await app.type("id:message-input", "The new chat is usable");
      await app.keyboard.press("enter");
      await app.waitUntil(() => app.texts().some((text) => text.includes("The new chat is usable")));
      expect(app.shows("id:agent-not-found")).toBe(false);
    } finally {
      app.dispose();
    }
  });
});

describe("session.back-to-parent.test", () => {
  const ROUTE_KEY = "@hoorse:dev/session-route";
  const ARCHIVE_PARENT_KEY = "@hoorse:dev/session-archive-parent";
  const ARCHIVE_READS_KEY = "@hoorse:dev/session-archive-reads";
  const WINDOW = { platform: "macos" as const, width: 1440, height: 900 };
  /** The child opened full-screen (History's read-only open), so its pill navigates. */
  const CHILD = "archived:" + fixtureIds.childDone;
  const archiveReads = (app: App) => Number(app.storage()[ARCHIVE_READS_KEY] ?? "0");

  test("Back to parent opens an archived parent read-only and stays there", async () => {
    using app = await open("./Entry.tsx", { clock: {}, ...WINDOW, storage: { [ROUTE_KEY]: CHILD, [ARCHIVE_PARENT_KEY]: "1" } });
    // Only the archive list holds the parent: the pill appears once it is read.
    await app.waitFor("id:composer-parent-agent-pill");
    await app.press("id:composer-parent-agent-pill");
    await app.waitUntil(() => app.count("id:composer-parent-agent-pill") === 0);
    await app.waitFor("id:agent-archived-callout");
    // Long enough for the archive exit (a session archived under the user leaves the screen) to have run.
    await app.wait(400);
    expect(app.shows("id:session-screen")).toBe(true);
    expect(app.shows("id:agent-archived-callout")).toBe(true);
    expect(app.shows("id:agent-unarchive")).toBe(true);
  });

  test("the archive list is read once for a child whose parent the catalog lacks, and not for one it lists", async () => {
    {
      using app = await open("./Entry.tsx", { clock: {}, ...WINDOW, storage: { [ROUTE_KEY]: CHILD } });
      await app.waitFor("id:composer-parent-agent-pill");
      await app.wait(400);
      expect(archiveReads(app)).toBe(0);
    }
    using app = await open("./Entry.tsx", { clock: {}, ...WINDOW, storage: { [ROUTE_KEY]: CHILD, [ARCHIVE_PARENT_KEY]: "1" } });
    await app.waitFor("id:composer-parent-agent-pill");
    await app.wait(400);
    expect(archiveReads(app)).toBe(1);
  });
});

describe("session.underfilled.test", () => {
  const ROUTE_KEY = "@hoorse:dev/session-route";
  const FIXTURE_KEY = "@hoorse:dev/session-fixture";

  test("an underfilled chat loads older history until the prompt shows", async () => {
    const app = await open("./Entry.tsx", {
      clock: {},
      platform: "macos",
      width: 1280,
      height: 900,
      storage: {
        [ROUTE_KEY]: TIMELINE_FIXTURE_IDS.underfilledTurn,
        [FIXTURE_KEY]: JSON.stringify({ underfilledTurn: true }),
      },
    });
    await app.waitFor("id:session-composer");
    // The tail is 20 tool steps of one still-running turn: folded, they are a row or two, far
    // short of the viewport, and the prompt sits on the next older page.
    await app.waitUntil(() => app.texts().includes("Underfilled fixture prompt: load my older history."));
    app.dispose();
  });
});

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

describe("session.tree-drag.test", () => {
  async function sessionWithFiles(): Promise<App> {
    const app = await open("./Entry.tsx", {
      clock: {},
      platform: "macos",
      width: 1200,
      height: 900,
      storage: {
        "@hoorse:dev/session-route": "ses_tl_media",
        "nsh.window:main": JSON.stringify({ mode: "normal", bounds: { origin: { x: 0, y: 0 }, size: { width: 1200, height: 900 } } }),
      },
    });
    await app.waitFor("id:session-screen");
    await app.keyboard.press("mod+l");
    await app.waitFor("id:file-explorer-pane");
    await app.waitFor("id:file-explorer-row-0");
    return app;
  }

  /** The drag delta from the README.md row into the upper half of the chat, above the composer. */
  function deltaToTranscript(app: App) {
    const row = app.layout("label:README.md")!;
    const chat = app.layout("id:session-screen")!;
    return {
      x: chat.x + chat.width / 2 - (row.x + row.width / 2),
      y: chat.y + chat.height / 3 - (row.y + row.height / 2),
    };
  }

  test("dragging a tree file row over the transcript previews, highlights, and attaches on release", async () => {
    const app = await sessionWithFiles();
    await app.waitFor("label:README.md");
    await app.dragAndHold(rowOf(app, "README.md"), deltaToTranscript(app));
    await app.waitFor("id:tree-drag-preview");
    expect(app.shows("id:file-drop-backdrop")).toBe(true);
    await app.drop();
    await app.waitFor("id:composer-file-attachment-pill");
    expect(app.texts()).toContain("README.md");
    app.dispose();
  });

  test("releasing a tree drag elsewhere, or pressing Escape mid-drag, attaches nothing", async () => {
    const app = await sessionWithFiles();
    await app.waitFor("label:README.md");
    await app.dragAndHold(rowOf(app, "README.md"), { x: 30, y: 40 });
    await app.waitFor("id:tree-drag-preview");
    await app.drop();
    await app.waitUntil(() => !app.shows("id:tree-drag-preview"));
    expect(app.shows("id:composer-file-attachment-pill")).toBe(false);

    await app.dragAndHold(rowOf(app, "README.md"), deltaToTranscript(app));
    await app.waitFor("id:tree-drag-preview");
    await app.keyboard.press("escape");
    await app.drop();
    await app.waitUntil(() => !app.shows("id:tree-drag-preview"));
    expect(app.shows("id:composer-file-attachment-pill")).toBe(false);
    app.dispose();
  });

  test("closing Files during a tree drag ends it: nothing stays on screen after the release and nothing attaches", async () => {
    const app = await sessionWithFiles();
    await app.waitFor("label:README.md");
    await app.dragAndHold(rowOf(app, "README.md"), deltaToTranscript(app));
    await app.waitFor("id:tree-drag-preview");
    await app.keyboard.press("mod+l");
    await app.waitFor("id:file-explorer-pane", { state: "gone" });
    await app.waitFor("id:tree-drag-preview", { state: "gone" });
    await app.drop();
    await app.waitFor("id:file-drop-backdrop", { state: "gone" });
    expect(app.shows("id:composer-file-attachment-pill")).toBe(false);
    // Opened again, Files does not bring a stale drag back.
    await app.keyboard.press("mod+l");
    await app.waitFor("id:file-explorer-pane");
    expect(app.shows("id:tree-drag-preview")).toBe(false);
    expect(app.shows("id:file-drop-backdrop")).toBe(false);
    app.dispose();
  });
});

describe("session.tracks.test", () => {
  const ROUTE_KEY = "@hoorse:dev/session-route";
  const MEDIA = "ses_tl_media";
  /** The tail clearance (20 + a 29.4 pt pill + 8) and the control clearance (8 + 29.4 + 8), each to the point. */
  const TAIL_CLEARANCE = 57;
  const CONTROL_CLEARANCE = 45;
  /** TURN_FOOTER_BOTTOM_SPACING: a turn footer at the tail already leaves this much. */
  const FOOTER_SPACING = 32;

  /** The app restores its window's bounds (nsh.json `restoreBounds`): the window is this size. */
  async function session(route: string, width = 1200, storage: Record<string, string> = {}): Promise<App> {
    const app = await open("./Entry.tsx", {
      clock: {},
      platform: "macos",
      width,
      height: 900,
      storage: {
        [ROUTE_KEY]: route,
        "nsh.window:main": JSON.stringify({ mode: "normal", bounds: { origin: { x: 0, y: 0 }, size: { width, height: 900 } } }),
        ...storage,
      },
    });
    await app.waitFor("id:session-screen");
    return app;
  }

  function last(app: App, selector: string) {
    return app.layout(`${selector} >> nth=${Math.max(0, app.count(selector) - 1)}`)!;
  }

  /** How far above the list's bottom the Scroll to bottom control sits. */
  function controlOffset(app: App): number {
    const list = app.layout("id:agent-stream-list")!;
    const control = app.layout("id:scroll-to-bottom-container")!;
    return list.y + list.height - (control.y + control.height);
  }

  test("while the tracks bar shows, the transcript's tail and Scroll to bottom keep clear of it", async () => {
    const app = await session(MEDIA);
    await app.waitFor("text:Write the changelog entry.");
    await app.waitFor("id:composer-mcp-pill");
    const pill = app.layout("id:composer-mcp-pill")!;
    // The completed turn's footer ends the transcript and already leaves 32: the inset adds the rest of 57.
    await app.waitFor("id:bottom-overlay-inset");
    expect(app.layout("id:bottom-overlay-inset")!.height).toBe(TAIL_CLEARANCE - FOOTER_SPACING);
    const footer = last(app, "id:turn-footer-row");
    const footerContentBottom = footer.y + footer.height - FOOTER_SPACING;
    // The last row ends at least 20 above the pills.
    expect(pill.y - footerContentBottom).toBeGreaterThanOrEqual(20);
    // Scroll to bottom sits 45 above the list's bottom, above the pills.
    expect(controlOffset(app)).toBe(CONTROL_CLEARANCE);
    const button = app.layout("id:scroll-to-bottom-button")!;
    expect(button.y + button.height).toBeLessThanOrEqual(pill.y);
  });

  test("an archived session has no tracks and no clearance; Unarchive brings both", async () => {
    const app = await session(`archived:${fixtureIds.archived}`);
    await app.waitFor("id:agent-archived-callout", { timeout: 10_000 });
    expect(app.count("id:composer-track-bar")).toBe(0);
    expect(app.count("id:bottom-overlay-inset")).toBe(0);
    expect(controlOffset(app)).toBe(16);
    await app.press("id:agent-unarchive");
    await app.waitFor("id:composer-track-bar", { timeout: 10_000 });
    // No turn footer at the tail here: the whole 57.
    await app.waitFor("id:bottom-overlay-inset");
    expect(app.layout("id:bottom-overlay-inset")!.height).toBe(TAIL_CLEARANCE);
    expect(controlOffset(app)).toBe(CONTROL_CLEARANCE);
  });

  test("while the outline rail shows, the composer's lane takes the chat column's gutters", async () => {
    // A 946 pane (past the 304 sidebar and the panes' gaps): the rail's gutters are 60 on the left and 16 on the right (the 16 pt
    // floor; the 900 column is wider than the room left), and the column fills the 870 that is left.
    const app = await session(MEDIA, 1258);
    await app.waitFor("id:chat-outline-rail");
    await app.waitFor("id:composer-mcp-pill");
    const list = app.layout("id:agent-stream-list")!;
    expect(list.width).toBe(946);
    const composer = app.layout("id:session-composer")!;
    // The composer keeps its own 16 inside the lane: 60 - 16 on the left, 16 - 16 on the right.
    expect(composer.x - list.x).toBe(44);
    expect(list.x + list.width - (composer.x + composer.width)).toBe(0);
    // Its column (the tracks' pills) is the chat's own 900 column capped to the 870 the pane leaves, edge to edge.
    const message = last(app, "id:assistant-message");
    expect(message.x - list.x).toBe(60);
    expect(app.layout("id:composer-mcp-pill")!.x).toBe(message.x);
    // Scroll to bottom centers on the chat column, not the pane.
    const button = app.layout("id:scroll-to-bottom-button")!;
    expect(button.x + button.width / 2).toBe(message.x + message.width / 2);
  });

  test("the composer column is the transcript's column, edge to edge, at 1288 and 1600", async () => {
    for (const [width, columnWidth] of [[1288, 900], [1600, 900]] as const) {
      const app = await session(MEDIA, width);
      await app.waitFor("id:message-input-surface");
      await app.waitFor("id:assistant-message");
      const content = last(app, "id:assistant-message");
      const surface = app.layout("id:message-input-surface")!;
      // The transcript is one 900 pt column; the 1288 window's outline rail leaves it 900 too, and the composer is that same column.
      expect(content.width).toBe(columnWidth);
      expect(surface.width).toBe(content.width);
      expect(surface.x).toBe(content.x);
      app.dispose();
    }
  });
});

describe("open-read.test", () => {
  const ENTRY = "./OpenReadEntry.tsx";
  // The real clock: on a manual clock the first view is never sent (its waitUntil ran out), so these two keep real waits.
  const WINDOW = { platform: "macos" as const, width: 1100, height: 760 };
  const REVIEW = "ses_fx_review";
  const FAILED = "ses_fx_failed";
  const route = (sessionId: string) => JSON.stringify({ kind: "session", hostId: "local", sessionId });
  const views = (app: { texts(): string[] }) =>
    (app.texts().find((t) => t.startsWith("views:")) ?? "views:").slice("views:".length).split(",").filter(Boolean);
  const viewed = (app: { texts(): string[] }, id: string) => views(app).filter((v) => v.startsWith(`${id}@`));

  test("the open chat is viewed up to its completion, again after a return to the app, not while hidden", async () => {
    const app = await open(ENTRY, { ...WINDOW, storage: { "@hoorse:app/last-route": route(REVIEW) } });
    await app.waitFor("id:views");
    await app.waitUntil(() => viewed(app, REVIEW).length === 1);

    // Hidden, a later completion waits; it is viewed once the app is back.
    await app.setLifecycle("background");
    await app.press("id:finish-review");
    await app.wait(300);
    expect(viewed(app, REVIEW).length).toBe(1);
    await app.setLifecycle("active");
    await app.waitUntil(() => viewed(app, REVIEW).length === 2);

    // While it shows, the next one is viewed at once.
    await app.press("id:finish-review");
    await app.waitUntil(() => viewed(app, REVIEW).length === 3);
    app.dispose();
  });

  test("only the routed session is viewed, and not while its host is offline", async () => {
    const app = await open(ENTRY, { ...WINDOW, storage: { "@hoorse:app/last-route": route(REVIEW) } });
    await app.waitFor("id:views");
    await app.waitUntil(() => viewed(app, REVIEW).length === 1);
    await app.press("id:go-history");
    await app.press("id:finish-review");
    await app.wait(300);
    expect(viewed(app, REVIEW).length).toBe(1);
    expect(viewed(app, FAILED)).toEqual([]);

    await app.press("id:go-failed");
    await app.waitUntil(() => viewed(app, FAILED).length === 1);
    await app.press("id:offline");
    await app.press("id:finish-failed");
    await app.wait(300);
    expect(viewed(app, FAILED).length).toBe(1);
    await app.press("id:online");
    await app.waitUntil(() => viewed(app, FAILED).length === 2);
    expect(viewed(app, REVIEW).length).toBe(1);
    app.dispose();
  });
});

describe("session.chat-width.test", () => {
  const ROUTE_KEY = "@hoorse:dev/session-route";
  const FIXTURE_KEY = "@hoorse:dev/session-fixture";
  const PANEL_KEY = "@hoorse:app/panel-state";
  const MEDIA = TIMELINE_FIXTURE_IDS.media;
  const CHOICES = [
    { id: "standard", width: 900 },
    { id: "wide", width: 1040 },
    { id: "wider", width: 1240 },
    { id: "full", width: null },
  ] as const;
  type Choice = (typeof CHOICES)[number];

  const windowOf = (width: number, height: number) => ({
    "nsh.window:main": JSON.stringify({ mode: "normal", bounds: { origin: { x: 0, y: 0 }, size: { width, height } } }),
  });

  async function openMac(width: number, storage: Record<string, string> = {}): Promise<App> {
    const app = await open("./Entry.tsx", {
      clock: {},
      platform: "macos",
      width,
      height: 900,
      storage: { [ROUTE_KEY]: MEDIA, ...windowOf(width, 900), ...storage },
    });
    await app.waitFor("id:session-screen");
    await app.waitFor("id:message-input-surface");
    await app.waitFor("id:assistant-message");
    return app;
  }

  const prefixOf = (scope: string | undefined) => (scope ? `${scope} >> ` : "");

  function frames(app: App, scope?: string) {
    const p = prefixOf(scope);
    const list = app.layout(`${p}id:agent-stream-list`)!;
    const column = app.layout(`${p}id:assistant-message >> nth=0`)!;
    const composer = app.layout(`${p}id:message-input-surface`)!;
    const rail = app.count(`${p}id:chat-outline-rail`) > 0;
    return { list, column, composer, rail };
  }

  function expected(list: { x: number; width: number }, rail: boolean, choice: Choice) {
    const pane = list.width;
    const left = rail ? 60 : 16;
    const right = rail ? (choice.width === null ? 16 : Math.min(60, Math.max(16, pane - 60 - choice.width))) : 16;
    const available = pane - left - right;
    const width = choice.width === null ? available : Math.min(choice.width, available);
    return { x: list.x + left + (available - width) / 2, width };
  }

  async function applyChatWidth(app: App, choice: Choice, scope?: string): Promise<void> {
    await app.host.send("dev.session-appearance", { chatWidth: choice.id });
    await app
      .waitUntil(() => {
        const p = prefixOf(scope);
        const list = app.layout(`${p}id:agent-stream-list`);
        const composer = app.layout(`${p}id:message-input-surface`);
        if (!list || !composer) return false;
        const want = expected(list, app.count(`${p}id:chat-outline-rail`) > 0, choice);
        return composer.width === want.width && composer.x === want.x;
      }, { timeout: 1_000 })
      .catch(() => undefined);
  }

  function check(label: string, app: App, choice: Choice, scope?: string): void {
    const { list, column, composer, rail } = frames(app, scope);
    const want = expected(list, rail, choice);
    console.log(
      `CHAT_WIDTH_FRAME ${JSON.stringify({
        case: label,
        choice: choice.id,
        pane: list.width,
        rail,
        columnX: column.x,
        columnWidth: column.width,
        composerX: composer.x,
        composerWidth: composer.width,
      })}`,
    );
    expect(composer.x).toBe(column.x);
    expect(composer.width).toBe(column.width);
    expect(column.x).toBe(want.x);
    expect(column.width).toBe(want.width);
    // Centred in the pane when the column has its chosen width and the rail's 60 on the left leaves 60 on the right
    // too; past that the right gutter gives way first (1288 with the 304 sidebar: 36), so the column sits that far off.
    if (choice.width !== null && want.width === choice.width && (!rail || list.width - choice.width >= 120)) {
      expect(Math.abs(column.x + column.width / 2 - (list.x + list.width / 2))).toBeLessThanOrEqual(1);
    }
    if (choice.width === null) {
      expect(list.x + list.width - (column.x + column.width)).toBe(16);
      if (!rail) expect(column.x - list.x).toBe(16);
    }
  }

  async function macCase(
    label: string,
    width: number,
    options: { sidebar?: boolean; panel?: boolean; sideChat?: boolean } = {},
  ): Promise<void> {
    const { sidebar = true, panel = false, sideChat = false } = options;
    if (sideChat) return sideChatCase(label, width, sidebar);
    const app = await openMac(width, sidebar ? {} : { [PANEL_KEY]: JSON.stringify({ agentListOpen: false }) });
    if (panel) {
      const before = app.layout("id:agent-stream-list")!.width;
      await app.press("id:side-panel-toggle");
      await app.waitFor("id:side-panel-column");
      await app.waitUntil(() => app.layout("id:agent-stream-list")!.width < before);
    }
    for (const choice of CHOICES) {
      await applyChatWidth(app, choice);
      check(label, app, choice);
      const pill = app.layout("id:composer-mcp-pill");
      if (pill) expect(pill.x).toBe(app.layout("id:assistant-message >> nth=0")!.x);
    }
    app.dispose();
  }

  async function sideChatCase(label: string, width: number, sidebar: boolean): Promise<void> {
    const app = await openMac(width, sidebar ? {} : { [PANEL_KEY]: JSON.stringify({ agentListOpen: false }) });
    await app.waitUntil(() => app.enabled("id:side-chat-availability"));
    await app.press("id:side-chat-availability");
    await app.waitFor("id:side-chat-session");
    await app.type("id:side-chat-session >> id:message-input", "Side question");
    await app.keyboard.press("enter");
    await app.waitUntil(() => app.count("id:side-chat-session >> id:assistant-message") > 0, { timeout: 15_000 });
    for (const choice of CHOICES) {
      await applyChatWidth(app, choice);
      check(`${label} main chat`, app, choice, "id:session-screen");
      await app
        .waitUntil(() => {
          const side = app.layout("id:side-chat-session >> id:message-input-surface");
          const list = app.layout("id:side-chat-session >> id:agent-stream-list");
          if (!side || !list) return false;
          const want = expected(list, false, choice);
          return side.width === want.width && side.x === want.x;
        }, { timeout: 1_000 })
        .catch(() => undefined);
      check(`${label} side chat`, app, choice, "id:side-chat-session");
    }
    app.dispose();
  }

  // One case per width, panel and device: each opens an app per row (19 in all, 3.4 s on a quiet host), and one case
  // holding them all took 31 s on a loaded one, past the runner's 30 s limit.
  for (const width of [700, 900, 1100, 1280, 1600, 2560]) {
    test(`the composer's outer frame and the transcript column share one frame at a Mac width of ${width}`, async () => {
      await macCase(`mac ${width} sidebar docked`, width);
      await macCase(`mac ${width} sidebar hidden`, width, { sidebar: false });
    });
  }

  test("the composer's outer frame and the transcript column share one frame beside a side panel or a side chat", async () => {
    await macCase("mac 1600 side panel", 1600, { panel: true });
    await macCase("mac 2560 side panel", 2560, { panel: true });
    await macCase("mac 1600 side chat sidebar docked", 1600, { sideChat: true });
    await macCase("mac 1600 side chat sidebar hidden", 1600, { sideChat: true, sidebar: false });
  });

  test("the composer's outer frame and the transcript column share one frame across iPad widths", async () => {
    const ipads = [
      { label: "ipad 834 portrait", width: 834, height: 1194 },
      { label: "ipad 1194 landscape", width: 1194, height: 834 },
      { label: "ipad 678 split", width: 678, height: 1194 },
    ];
    for (const ipad of ipads) {
      const app = await open("./Entry.tsx", {
        clock: {},
        platform: "ios",
        width: ipad.width,
        height: ipad.height,
        safeArea: { top: 24, bottom: 20 },
        storage: { [ROUTE_KEY]: MEDIA },
      });
      await app.waitFor("id:launch-cover", { state: "gone", timeout: 15_000 });
      await app.waitFor("id:session-header");
      await app.waitFor("id:message-input-surface");
      await app.waitFor("id:assistant-message");
      for (const choice of CHOICES) {
        await applyChatWidth(app, choice);
        check(ipad.label, app, choice);
      }
      app.dispose();
    }
  });

  test("permission and question cards follow every chat width", async () => {
    for (const [route, cardId] of [
      [fixtureIds.needsPermission, "id:permission-request-card"],
      [fixtureIds.needsAnswer, "id:question-form-card"],
    ] as const) {
      const app = await open("./Entry.tsx", {
        clock: {},
        platform: "macos",
        width: 1600,
        height: 900,
        storage: { [ROUTE_KEY]: route, ...windowOf(1600, 900) },
      });
      await app.waitFor("id:session-screen");
      await app.waitFor(cardId);
      await app.waitFor("id:message-input-surface");
      for (const choice of CHOICES) {
        await applyChatWidth(app, choice);
        const list = app.layout("id:agent-stream-list")!;
        const want = expected(list, app.count("id:chat-outline-rail") > 0, choice);
        const card = app.layout(cardId)!;
        const composer = app.layout("id:message-input-surface")!;
        const pending = app.layout("id:agent-stream-pending-requests");
        console.log(
          `CHAT_WIDTH_CARD ${JSON.stringify({
            card: cardId,
            choice: choice.id,
            pane: list.width,
            cardX: card.x,
            cardWidth: card.width,
            composerX: composer.x,
            composerWidth: composer.width,
          })}`,
        );
        expect([composer.x, composer.width]).toEqual([want.x, want.width]);
        expect([card.x, card.width]).toEqual([want.x, want.width]);
        if (pending) expect([pending.x, pending.width]).toEqual([want.x, want.width]);
      }
      app.dispose();
    }
  });

  test("notices and the tracks bar follow every chat width", async () => {
    const app = await open("./Entry.tsx", {
      clock: {},
      platform: "macos",
      width: 1600,
      height: 900,
      storage: { [ROUTE_KEY]: MEDIA, [FIXTURE_KEY]: JSON.stringify({ service: "older" }), ...windowOf(1600, 900) },
    });
    await app.waitFor("id:session-screen");
    await app.waitFor("id:session-service-version");
    await app.waitFor("id:composer-mcp-pill");
    await app.waitFor("id:assistant-message");
    for (const choice of CHOICES) {
      await applyChatWidth(app, choice);
      check("notice and tracks chat", app, choice);
      const column = app.layout("id:assistant-message >> nth=0")!;
      const composer = app.layout("id:message-input-surface")!;
      const notice = app.layout("id:session-service-version")!;
      expect([notice.x, notice.width]).toEqual([composer.x, composer.width]);
      expect(app.layout("id:composer-mcp-pill")!.x).toBe(column.x);
    }
    app.dispose();
  });

  test("changing the chat width updates the open chat at once, without remounting the transcript or losing its place", async () => {
    const width = 1600;
    const app = await open("./Entry.tsx", {
      clock: {},
      platform: "macos",
      width,
      height: 900,
      // The Work card column would take its 272 pt of the window: this test measures the chat column across the whole of it.
      // Hide the card in this session only (the per-session saved choice).
      storage: {
        [ROUTE_KEY]: fixtureIds.longTimeline,
        ...windowOf(width, 900),
        [PANEL_KEY]: JSON.stringify({ agentListOpen: false }),
        "@hoorse:work-card/session-state": JSON.stringify({
          version: 1,
          entries: [["local\u0000" + fixtureIds.longTimeline, { hidden: true }]],
        }),
      },
    });
    await app.waitFor("id:session-screen");
    await app.waitFor("id:message-input-surface");
    await app.waitFor("text:Finish the loop conversion and run the whole suite.");
    await app.scroll("id:agent-stream-list", -900);
    const anchor = "text:Jitter trades a little average latency for far fewer thundering herds.";
    await app.waitFor(anchor);
    const inView = () => {
      const view = app.layout(anchor)!;
      const list = app.layout("id:agent-stream-list")!;
      return !view.hidden && view.y + view.height > list.y && view.y < list.y + list.height;
    };
    expect(inView()).toBe(true);
    const before = app.workCounts();
    await app.host.send("dev.session-appearance", { chatWidth: "wide" });
    await app.waitUntil(() => app.layout("id:message-input-surface")!.width === 1040);
    const after = app.workCounts();
    console.log(`CHAT_WIDTH_LIVE wide ${JSON.stringify({ before, after })}`);
    const column = app.layout("id:assistant-message >> nth=0")!;
    const composer = app.layout("id:message-input-surface")!;
    expect([composer.x, composer.width]).toEqual([column.x, column.width]);
    expect(column.width).toBe(1040);
    expect(inView()).toBe(true);
    expect(app.shows("id:scroll-to-bottom-button")).toBe(true);
    // One CSS token changes: the transcript is not remounted and no cascade of row renders follows.
    expect(after.commits - before.commits).toBeLessThanOrEqual(10);
    expect(after.mountItems - before.mountItems).toBeLessThan(800);

    await app.host.send("dev.session-appearance", { chatWidth: "full" });
    // The window less the pane's 4 pt gap on each side and the chat's gutters (60 and 16).
    await app.waitUntil(() => app.layout("id:message-input-surface")!.width === width - 8 - 76);
    expect(inView()).toBe(true);
    const fullColumn = app.layout("id:assistant-message >> nth=0")!;
    const fullComposer = app.layout("id:message-input-surface")!;
    expect([fullComposer.x, fullComposer.width]).toEqual([fullColumn.x, fullColumn.width]);
    expect(width - (fullColumn.x + fullColumn.width)).toBe(4 + 16);
    app.dispose();
  });

  test("changing the Work column width re-lays out the column on a long chat at once, without remounting the transcript or losing its place", async () => {
    const width = 1700;
    // The real clock, not the test one: the repaint times below are wall time.
    const app = await open("./Entry.tsx", {
      platform: "macos",
      width,
      height: 900,
      storage: { [ROUTE_KEY]: fixtureIds.longTimeline, ...windowOf(width, 900), [PANEL_KEY]: JSON.stringify({ agentListOpen: false }) },
    });
    await app.waitFor("id:session-screen");
    await app.waitFor("id:message-input-surface");
    await app.waitFor("text:Finish the loop conversion and run the whole suite.");
    await app.waitFor("id:work-column >> id:work-card");
    await app.scroll("id:agent-stream-list", -900);
    const anchor = "text:Jitter trades a little average latency for far fewer thundering herds.";
    await app.waitFor(anchor);
    const inView = () => {
      const view = app.layout(anchor)!;
      const list = app.layout("id:agent-stream-list")!;
      return !view.hidden && view.y + view.height > list.y && view.y < list.y + list.height;
    };
    expect(inView()).toBe(true);
    // Standard, 264 pt on a window this wide, is today's column; the chat keeps its 900 pt beside it.
    // The card fills the column's pane: 28 pt more than the setting's width.
    expect(app.layout("id:work-card")!.width).toBe(264 + 28);
    const timings: Record<string, number> = {};
    const before = app.workCounts();
    for (const [choice, card] of [[-17, 199], [10, 264], [25, 300], [40, 336], [0, 264]] as const) {
      const started = performance.now();
      await app.host.send("dev.session-appearance", { workWidth: choice });
      await app.waitUntil(() => app.layout("id:work-card")?.width === card + 28);
      timings[choice] = Math.round(performance.now() - started);
      expect(app.layout("id:work-column")!.width).toBe(card + 32);
      expect(inView()).toBe(true);
    }
    const after = app.workCounts();
    console.log(`WORK_WIDTH_LIVE ${JSON.stringify({ timings, before, after })}`);
    // One bound value: five changes cost two commits each, and the transcript's rows are laid out again, not mounted again.
    expect(after.commits - before.commits).toBeLessThanOrEqual(15);
    expect(after.mountItems - before.mountItems).toBeLessThan(5 * 300);
    app.dispose();
  });
});
