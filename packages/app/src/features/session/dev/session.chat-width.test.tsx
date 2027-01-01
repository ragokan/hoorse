// The transcript column's frame: the chat width and Work column width settings, the tracks bar and the outline rail.
//   nsh test src/features/session/dev/session.chat-width.test.tsx
import { describe, type App, expect, open, test } from "nsh/test";
import { fixtureIds } from "../../../core/fixtures";
import { warmUp } from "../../../testing/warm-up";
import { TIMELINE_FIXTURE_IDS } from "../../timeline/dev/fixture";

await warmUp("./Entry.tsx", { platform: "macos", width: 1280, height: 900 });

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
