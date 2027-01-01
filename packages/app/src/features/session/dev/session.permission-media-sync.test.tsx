// The docked edit permission's diff, a prompt's stored screenshots, and when the sync status toasts show.
//   nsh test src/features/session/dev/session.permission-media-sync.test.tsx
import { describe, type App, expect, open, test } from "nsh/test";
import { fixtureIds } from "../../../core/fixtures";
import { warmUp } from "../../../testing/warm-up";
import { STORED_THUMBS, TIMELINE_FIXTURE_IDS } from "../../timeline/dev/fixture";

await warmUp("./Entry.tsx", { platform: "android", width: 412, height: 915, safeArea: { top: 24, bottom: 24 } });
await warmUp("./SyncStatusEntry.tsx", { platform: "macos", width: 900, height: 400 });

describe("sync-status.test", () => {
  async function toast(): Promise<App> {
    const app = await open("./SyncStatusEntry.tsx", { platform: "macos", width: 900, height: 400, clock: {} });
    await app.waitFor("id:set-none");
    return app;
  }

  const shown = (app: App, state: "loading" | "reconnecting" | "updating") => app.count(`id:agent-${state}-toast`) > 0;

  test("Updating messages shows after the delay, and never for a check that finishes inside it", async () => {
    const app = await toast();
    await app.press("id:set-updating");
    expect(shown(app, "updating")).toBe(false);
    await app.clock!.runFor(300);
    expect(shown(app, "updating")).toBe(false);
    await app.clock!.runFor(400);
    expect(shown(app, "updating")).toBe(true);
    expect(app.shows("Updating messages")).toBe(true);
    await app.press("id:set-none");
    expect(shown(app, "updating")).toBe(false);
    await app.press("id:set-updating");
    await app.clock!.runFor(300);
    await app.press("id:set-none");
    await app.clock!.runFor(500);
    expect(shown(app, "updating")).toBe(false);
  });

  // A resume, a created chat and a repair are quiet: the chat is not known to be behind. A check that
  // outlasts the ceiling still shows, so a stuck sync cannot hide.
  test("a quiet catch-up shows only once it outlasts the ceiling, and never inside it", async () => {
    const app = await toast();
    await app.press("id:set-quiet-updating");
    await app.clock!.runFor(1_000);
    expect(shown(app, "updating")).toBe(false);
    await app.clock!.runFor(2_200);
    expect(shown(app, "updating")).toBe(true);
    await app.press("id:set-none");
    expect(shown(app, "updating")).toBe(false);
    await app.press("id:set-quiet-updating");
    await app.clock!.runFor(1_500);
    await app.press("id:set-none");
    await app.clock!.runFor(2_500);
    expect(shown(app, "updating")).toBe(false);
  });

  test("keeps a returning window's reattach quiet, then reports it if it stalls", async () => {
    const app = await toast();
    await app.press("id:set-quiet-reconnecting");
    await app.clock!.runFor(1_000);
    expect(shown(app, "reconnecting")).toBe(false);
    await app.clock!.runFor(2_200);
    expect(shown(app, "reconnecting")).toBe(true);
  });

  test("keeps the blank-chat and connection states immediate, without naming the host", async () => {
    const app = await toast();
    await app.press("id:set-loading");
    expect(shown(app, "loading")).toBe(true);
    expect(app.shows("Loading conversation")).toBe(true);
    await app.press("id:set-reconnecting");
    expect(shown(app, "reconnecting")).toBe(true);
    expect(shown(app, "loading")).toBe(false);
    expect(app.shows("Reconnecting")).toBe(true);
  });
});

describe("session.permission-diff.test", () => {
  const ROUTE_KEY = "@hoorse:dev/session-route";
  const FIXTURE_KEY = "@hoorse:dev/session-fixture";
  const ANDROID = { platform: "android" as const, width: 412, height: 915, safeArea: { top: 24, bottom: 24 } };
  const MAC = { platform: "macos" as const, width: 1280, height: 900 };
  const PHONE_384 = { ...ANDROID, width: 384 };
  const VIEWER = "id:permission-request-card >> id:diff-viewer";
  const DETAILS = "id:permission-request-card >> id:tool-call-details";

  /** The session with its edit permission docked: `fixture` as the fixture's options, `ready` a line of the diff to wait for. */
  async function edit(size: typeof ANDROID | typeof MAC, fixture: object, ready: string): Promise<App> {
    const app = await open("./Entry.tsx", { ...size, storage: { [ROUTE_KEY]: fixtureIds.longTimeline, [FIXTURE_KEY]: JSON.stringify(fixture) } });
    await app.waitFor("id:session-screen", { timeout: 10_000 });
    await app.waitFor("id:launch-cover", { state: "gone", timeout: 10_000 });
    await app.waitFor(VIEWER);
    await app.waitFor(`${VIEWER} >> ${ready}`);
    await app.wait(500);
    return app;
  }

  const longEdit = (size: typeof ANDROID | typeof MAC) => edit(size, { longEdit: true }, "text:/const url/ >> nth=0");

  // On a compact phone the card's details are capped at 40 % of the window, not 200 pt: 13 pt code wrapped under 384 pt of
  // width runs a six-line edit to about 230 pt, which 200 cut in the middle of its last line.
  for (const [name, fixture, ready] of [
    ["a six-line edit", {}, "text:/Math.round/ >> nth=0"],
    ["a long edit", { longEdit: true }, "text:/const url/ >> nth=0"],
  ] as const) {
    test(`android 384: the docked edit permission shows ${name} whole`, async () => {
      using app = await edit(PHONE_384, fixture, ready);
      expect(app.layout(DETAILS)!.height).toBeGreaterThanOrEqual(app.layout(VIEWER)!.height);
    });
  }

  test("android: a window's 40 % is the cap the docked edit permission's details scroll past", async () => {
    using app = await edit({ ...PHONE_384, height: 400 }, {}, "text:/Math.round/ >> nth=0");
    expect(Math.round(app.layout(DETAILS)!.height)).toBe(160);
  });

  test("android 384: the tool call sheet wraps the edit's long line as the permission card does", async () => {
    using app = await longEdit(PHONE_384);
    const rows = "id:tool-call-badge-header";
    await app.press(`${rows} >> nth=${app.count(rows) - 1}`);
    await app.waitFor("id:tool-call-sheet");
    const sheet = "id:tool-call-sheet >> id:diff-viewer";
    await app.waitFor(`${sheet} >> text:/const url/ >> nth=0`);
    const view = app.layout(sheet)!;
    const segments = app.count(`${sheet} >> text:/\\S/`);
    for (let i = 0; i < segments; i++) {
      const at = app.layout(`${sheet} >> text:/\\S/ >> nth=${i}`)!;
      expect(at.x + at.width).toBeLessThanOrEqual(view.x + view.width);
    }
  });

  test("android: the docked edit permission's long line wraps inside its card, the sign at the line's first row", async () => {
    using app = await longEdit(ANDROID);
    const view = app.layout(VIEWER)!;
    // The row height is a context line's; unwrapped, the diff is 4 rows and its insets, wrapped the two long lines take several each.
    const row = app.layout(`${VIEWER} >> text:/return attempt/`)!.height;
    expect(view.height).toBeGreaterThan(8 * row);
    const segments = app.count(`${VIEWER} >> text:/\\S/`);
    for (let i = 0; i < segments; i++) {
      const at = app.layout(`${VIEWER} >> text:/\\S/ >> nth=${i}`)!;
      expect(at.x + at.width).toBeLessThanOrEqual(view.x + view.width);
    }
    expect(app.count(`${VIEWER} >> text:\u2212`)).toBe(1);
    expect(app.count(`${VIEWER} >> text:+`)).toBe(1);
    const minus = app.layout(`${VIEWER} >> text:\u2212`)!;
    const first = app.layout(`${VIEWER} >> text:/const url/ >> nth=0`)!;
    expect(minus.y).toBe(first.y);
    expect(first.x).toBeGreaterThan(minus.x + minus.width);
  });

  test("macos: the same card's long line stays one row and scrolls sideways", async () => {
    using app = await longEdit(MAC);
    const view = app.layout(VIEWER)!;
    const row = app.layout(`${VIEWER} >> text:/return attempt/`)!.height;
    expect(view.height).toBeLessThan(8 * row);
    expect(app.layout(DETAILS)!.height).toBeLessThanOrEqual(200);
    const line = app.layout(`${VIEWER} >> text:/const url/ >> nth=0`)!;
    expect(line.height).toBe(row);
    expect(line.width).toBeGreaterThan(view.width);
  });
});

describe("session.stored-media.test", () => {
  const MAC = { platform: "macos" as const, width: 1280, height: 900 };
  const READS_KEY = "@hoorse:dev/session-media-reads";
  const reads = (app: App) => JSON.parse(app.storage()[READS_KEY] ?? "[]") as string[];
  const tile = (name: "wide" | "tall", state: string) => `label:Open ${name}.png >> id:tool-image-thumbnail${state}`;

  async function thumbs(fixture: object): Promise<App> {
    const app = await open("./Entry.tsx", {
      ...MAC,
      storage: {
        "@hoorse:dev/session-route": TIMELINE_FIXTURE_IDS.thumbs,
        "@hoorse:dev/session-fixture": JSON.stringify({ thumbs: true, storedThumbs: true, ...fixture }),
        "@hoorse:dev/session-sync": "0",
      },
    });
    await app.waitFor("id:user-message-image", { timeout: 15_000 });
    await app.waitFor("id:launch-cover", { state: "gone", timeout: 15_000 });
    return app;
  }

  test("a prompt's stored screenshots are read once; a failed one keeps its place and is read again when pressed", async () => {
    using app = await thumbs({ flakyMedia: STORED_THUMBS.wide });
    await app.waitFor(tile("tall", ""));
    await app.waitFor(tile("wide", "-failed"));
    const failed = app.layout("label:Open wide.png")!;
    expect(reads(app)).toEqual([STORED_THUMBS.wide, STORED_THUMBS.tall]);
    // No timer reads it again.
    await app.wait(1500);
    expect(reads(app)).toHaveLength(2);
    await app.press("label:Open wide.png");
    await app.waitFor("id:attachment-lightbox-image");
    await app.keyboard.press("escape");
    await app.waitFor(tile("wide", ""));
    expect(reads(app)).toEqual([STORED_THUMBS.wide, STORED_THUMBS.tall, STORED_THUMBS.wide]);
    expect(app.layout("label:Open wide.png")).toEqual(failed);
    // Kept in memory: offline they still show and open.
    await app.press("id:dev-host-offline");
    await app.waitFor(tile("tall", ""));
    await app.press("label:Open tall.png");
    await app.waitFor("id:attachment-lightbox-image");
    expect(reads(app)).toHaveLength(3);
  });

  test("offline, a stored screenshot that was never read holds its place, and is read once the host is back", async () => {
    using app = await thumbs({ flakyMedia: STORED_THUMBS.wide });
    await app.waitFor(tile("wide", "-failed"));
    await app.press("id:dev-host-offline");
    await app.waitFor(tile("wide", "-offline"));
    expect(app.count(tile("tall", ""))).toBe(1);
    await app.press("id:dev-host-online");
    await app.waitFor(tile("wide", ""));
    expect(reads(app)).toHaveLength(3);
  });
});
