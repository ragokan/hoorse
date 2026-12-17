// Headless tests of the sidebar on touch layouts (docs/mobile.md): the compact drawer (an Android phone,
// an iPad in Split View) and the iPad's wide touch layout. No hover there: the row's kebab always shows at touch
// size, a press opens the session, Rename opens the rename sheet.
//   nsh test src/features/sidebar/dev/mobile.test.tsx
import { type App, expect, open, test } from "nsh/test";
import { warmUp } from "../../../testing/warm-up";

const ENTRY = "./Entry.tsx";
const ANDROID = { clock: {}, platform: "android" as const, width: 412, height: 915, safeArea: { top: 24, bottom: 24 } };
const IPAD_PORTRAIT = { clock: {}, platform: "ios" as const, width: 834, height: 1194, safeArea: { top: 24, bottom: 20 } };
const IPAD_LANDSCAPE = { platform: "ios" as const, width: 1194, height: 834, safeArea: { top: 24, bottom: 20 } };
const IPAD_SPLIT = { clock: {}, platform: "ios" as const, width: 375, height: 1194, safeArea: { top: 24, bottom: 20 } };
const ROUTE_KEY = "@hoorse:app/last-route";
const route = (app: App) => app.storage()[ROUTE_KEY] ?? "";
const row = (id: string) => `id:sidebar-session-row-${id}`;

await warmUp(ENTRY, ANDROID);

/** iOS and Android hold a launch cover over the first frames (src/app platform/launch.tsx). */
async function launched(app: App) {
  await app.waitFor("id:launch-cover", { state: "gone" });
}

async function openDrawer(app: App) {
  await launched(app);
  // A cold start into the composer already opened the drawer (the startup reveal); press only when shut.
  await app.waitUntil(() => drawerOpen(app) || app.shows("id:header-menu-button"));
  if (!drawerOpen(app)) await app.press("id:header-menu-button");
  await app.waitFor(row("ses_fx_idle"));
  await app.wait(300);
}

/** The drawer rests open: its panel is drawn (MobilePanels fades the panel out once it settles closed). */
const drawerOpen = (app: App) => (app.viewStyle("id:mobile-panel-agent-list")?.effectiveOpacity ?? 0) > 0.5;

test("Android phone: the drawer's first row ends in the close button; a row press opens the session and closes it", async () => {
  const app = await open(ENTRY, ANDROID);
  await openDrawer(app);
  expect(drawerOpen(app)).toBe(true);
  // MobileSidebar: the round X at the end of the first nav row (New session), 44 pt.
  const close = app.layout("id:sidebar-close")!;
  const first = app.layout("id:sidebar-new-agent")!;
  expect(close.width).toBe(44);
  expect(close.x).toBeGreaterThanOrEqual(first.x + first.width);
  expect(Math.abs(close.y + close.height / 2 - (first.y + first.height / 2))).toBeLessThan(1);
  await app.press(row("ses_fx_idle"));
  await app.waitUntil(() => route(app).includes('"sessionId":"ses_fx_idle"'));
  await app.waitUntil(() => !drawerOpen(app));
  // The close button closes it too.
  await openDrawer(app);
  await app.press("id:sidebar-close");
  await app.waitUntil(() => !drawerOpen(app));
  app.dispose();
});

test("Android phone: pressing the session already open closes the drawer too", async () => {
  const app = await open(ENTRY, ANDROID);
  await openDrawer(app);
  await app.press(row("ses_fx_idle"));
  await app.waitUntil(() => route(app).includes('"sessionId":"ses_fx_idle"'));
  await app.waitUntil(() => !drawerOpen(app));
  await openDrawer(app);
  await app.press(row("ses_fx_idle"));
  await app.waitUntil(() => !drawerOpen(app));
  expect(route(app)).toContain('"sessionId":"ses_fx_idle"');
  app.dispose();
});

test("Android phone: archiving another session from the drawer keeps the drawer open, the route and the list's place", async () => {
  const app = await open(ENTRY, {
    ...ANDROID,
    storage: {
      [ROUTE_KEY]: JSON.stringify({ kind: "new", hostId: "local" }),
      "@hoorse:dev/sidebar-scenario": "large",
    },
  });
  await openDrawer(app);
  await app.scroll("id:sidebar-scroll", 1200);
  const archived = row("ses_fx_aurora_005");
  const anchor = row("ses_fx_aurora_002");
  await app.waitUntil(() => app.shows(archived) && app.layout(anchor) !== null, { timeout: 15_000 });
  const y = app.layout(anchor)!.y;
  const before = route(app);
  await app.press("id:sidebar-session-kebab-ses_fx_aurora_005");
  await app.waitFor("id:sidebar-workspace-menu-archive-ses_fx_aurora_005", { timeout: 10_000 });
  await app.press("id:sidebar-workspace-menu-archive-ses_fx_aurora_005");
  await app.waitFor(archived, { state: "gone" });
  await app.wait(400);
  expect(route(app)).toBe(before);
  expect(drawerOpen(app)).toBe(true);
  expect(Math.abs(app.layout(anchor)!.y - y)).toBeLessThan(1);
  // The Archived notice sits at the bottom, above the footer, and never covers the nav rows.
  await app.waitFor("id:toast");
  await app.waitFor("id:toast-action");
  const notice = app.layout("id:toast")!;
  const nav = app.layout("id:sidebar-nav-rows")!;
  const footer = app.layout("id:sidebar-footer")!;
  const overlaps = (a: typeof notice, b: typeof notice) =>
    a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
  expect(overlaps(notice, nav)).toBe(false);
  expect(overlaps(notice, footer)).toBe(false);
  expect(Math.abs(footer.y - (notice.y + notice.height) - 8)).toBeLessThanOrEqual(1);
  // Undo stays reachable and brings the archived row back.
  await app.press("id:toast-action");
  await app.waitFor(archived);
  expect(drawerOpen(app)).toBe(true);
  app.dispose();
});

// A drawer swiped open, or swiped closed, shows the chats it shows at rest. An inactive drawer used to be drawn
// without its status groups and the live rows past a group's preview; here the sidebar computes them whether the
// drawer is open or not.
test("Android phone: a swipe shows the drawer's chats as it opens, grouped by status", async () => {
  const app = await open(ENTRY, ANDROID);
  await openDrawer(app);
  await app.waitFor("id:sidebar-status-list");
  await app.press("id:sidebar-close");
  await app.waitUntil(() => !drawerOpen(app));
  await app.wait(300);
  // A finger drags the drawer in and rests halfway: the panel draws while it moves.
  expect(drawerOpen(app)).toBe(false);
  await app.dragAndHold("id:mobile-panel-agent", { x: 200, y: 0 });
  try {
    expect(drawerOpen(app)).toBe(true);
    expect(app.shows("id:sidebar-status-group-running")).toBe(true);
    expect(app.shows("id:sidebar-status-group-needs_input")).toBe(true);
    expect(app.shows(row("ses_fx_working"))).toBe(true);
  } finally {
    await app.drop();
  }
  app.dispose();
});

test("Android phone: a group past its preview keeps its running row while the drawer is swiped closed and open", async () => {
  const app = await open(ENTRY, { ...ANDROID, storage: { "@hoorse:dev/sidebar-scenario": "many-running" } });
  await openDrawer(app);
  // Done starts collapsed: open it so its preview (11 rows, the running chat's group is elsewhere) and Show more exist.
  await app.press("id:sidebar-status-group-done");
  await app.waitFor("label:Show more");
  const running = row("ses_fx_more_9");
  await app.waitFor(running);
  // Seven rows, the running one past them, and Show more for the rest (the 64 pt rows leave it below the fold).
  expect(app.shows(row("ses_fx_more_8"))).toBe(false);
  await app.scroll("id:sidebar-scroll", 2000);
  expect(app.shows("label:Show more")).toBe(true);
  const at = () => app.layout(running)!.y;
  const rest = at();
  // Swiped halfway closed: the same rows, in the same place.
  await app.dragAndHold("id:mobile-panel-agent-list", { x: -150, y: 0 });
  try {
    expect(app.shows(running)).toBe(true);
    expect(app.shows(row("ses_fx_more_8"))).toBe(false);
    expect(at()).toBe(rest);
  } finally {
    await app.drop();
  }
  await app.press("id:sidebar-close");
  await app.waitUntil(() => !drawerOpen(app));
  await app.wait(300);
  // Swiped halfway open again: no row comes or goes as the drawer turns active.
  await app.dragAndHold("id:mobile-panel-agent", { x: 200, y: 0 });
  try {
    expect(drawerOpen(app)).toBe(true);
    expect(app.shows(running)).toBe(true);
    expect(at()).toBe(rest);
  } finally {
    await app.drop();
  }
  app.dispose();
});

test("Android phone: no hover, so every row shows its 32 pt kebab; rows are the drawer's 65, a grouped row keeps its pill, and the age ends the meta line", async () => {
  const app = await open(ENTRY, ANDROID);
  await openDrawer(app);
  const row = "id:sidebar-session-row-ses_fx_idle";
  const kebab = app.layout("id:sidebar-session-kebab-ses_fx_idle")!;
  expect([kebab.width, kebab.height]).toEqual([32, 32]);
  // The drawer's `.srow`: 10.5 + two 22 pt lines + 10.5 (a 65 pitch on touch, like the pointer's).
  expect(app.layout(row)!.height).toBe(65);
  expect(app.shows("id:sidebar-session-kebab-ses_fx_review")).toBe(true);
  // A status group's row keeps its pill, as the Mac's does. The age (the Mac's compact stamp) follows it at the note
  // size and ends the meta line, so the title has its whole line but the kebab.
  expect(app.count(`${row} >> id:sidebar-workspace-status-chip`)).toBe(1);
  const pill = app.layout(`${row} >> id:sidebar-workspace-status-chip`)!;
  const age = app.layout(`${row} >> id:sidebar-workspace-timestamp`)!;
  const meta = app.layout(`${row} >> id:sidebar-workspace-meta-line`)!;
  const title = app.layout(`${row} >> id:sidebar-session-title-ses_fx_idle`)!;
  expect(age.x).toBeGreaterThanOrEqual(pill.x + pill.width);
  expect(Math.abs(age.y + age.height / 2 - (meta.y + meta.height / 2))).toBeLessThan(1);
  expect(Math.abs(age.x + age.width - (meta.x + meta.width))).toBeLessThan(1);
  expect(title.x + title.width).toBeLessThanOrEqual(kebab.x);
  expect(title.x + title.width).toBeGreaterThan(kebab.x - 12);
  const stamp = app.spanStyle(`${row} >> text:3h`);
  expect(stamp.fontSize).toBe(13);
  expect(stamp.color).toBe("#8e8e8eff");
  app.dispose();
});

test("Android phone: a pinned row keeps its status pill, with the age after it", async () => {
  const app = await open(ENTRY, { ...ANDROID, storage: { "@hoorse:dev/sidebar-daemon-version": "0.1.0" } });
  await openDrawer(app);
  await app.press("id:sidebar-session-kebab-ses_fx_idle");
  await app.waitFor("id:sidebar-workspace-menu-pin-ses_fx_idle");
  await app.press("id:sidebar-workspace-menu-pin-ses_fx_idle");
  const row = "id:sidebar-session-row-ses_fx_idle";
  await app.waitFor(`${row} >> id:sidebar-workspace-pinned-indicator`);
  await app.waitFor(`${row} >> id:sidebar-workspace-status-chip`);
  const pill = app.layout(`${row} >> id:sidebar-workspace-status-chip`)!;
  const age = app.layout(`${row} >> id:sidebar-workspace-timestamp`)!;
  expect(pill.height).toBe(22);
  expect(age.x).toBeGreaterThanOrEqual(pill.x + pill.width);
  app.dispose();
});

test("Android phone: Rename from the row's menu opens the rename sheet; Rename saves the title", async () => {
  const app = await open(ENTRY, ANDROID);
  await openDrawer(app);
  await app.press("id:sidebar-session-kebab-ses_fx_idle");
  await app.waitFor("id:sidebar-workspace-menu-rename-ses_fx_idle");
  await app.press("id:sidebar-workspace-menu-rename-ses_fx_idle");
  const sheet = "id:sidebar-session-rename-modal-ses_fx_idle";
  await app.waitFor(`${sheet}-input`);
  // Nothing is edited in the row itself.
  expect(app.count("id:sidebar-session-rename-ses_fx_idle")).toBe(0);
  expect(app.value(`${sheet}-input`)).toBe("Explain the event bus");
  await app.clear(`${sheet}-input`);
  await app.type(`${sheet}-input`, "Explain the bus");
  await app.press(`${sheet}-submit`);
  await app.waitUntil(() => !app.shows(`${sheet}-input`));
  await app.waitUntil(() => app.accessibility("id:sidebar-session-title-ses_fx_idle")?.name === "Explain the bus");
  app.dispose();
});

test("Android phone: a pinned row's sheet offers only Move above on the last row, and Move reorders the pinned group", async () => {
  const app = await open(ENTRY, { ...ANDROID, storage: { "@hoorse:dev/sidebar-daemon-version": "0.1.0" } });
  await openDrawer(app);
  for (const id of ["ses_fx_idle", "ses_fx_working"]) {
    await app.press(`id:sidebar-session-kebab-${id}`);
    await app.waitFor(`id:sidebar-workspace-menu-pin-${id}`);
    await app.press(`id:sidebar-workspace-menu-pin-${id}`);
    await app.waitUntil(() => !app.shows(`id:sidebar-workspace-menu-pin-${id}`));
  }
  await app.waitUntil(() => app.count("id:sidebar-workspace-pinned-indicator") === 2);
  const above = (a: string, b: string) => (app.layout(row(a))?.y ?? Infinity) < (app.layout(row(b))?.y ?? -Infinity);
  // The newest pin leads; the last row can only move up.
  await app.waitUntil(() => above("ses_fx_working", "ses_fx_idle"));
  await app.press("id:sidebar-session-kebab-ses_fx_idle");
  await app.waitFor("id:sidebar-workspace-menu-move-above-ses_fx_idle");
  expect(app.shows("id:sidebar-workspace-menu-move-below-ses_fx_idle")).toBe(false);
  await app.press("id:sidebar-workspace-menu-move-above-ses_fx_idle");
  await app.waitUntil(() => above("ses_fx_idle", "ses_fx_working"));
  app.dispose();
});

test("iPad, portrait and landscape: the docked sidebar keeps touch rows (kebab and age); Split View is the drawer", async () => {
  for (const size of [IPAD_PORTRAIT, IPAD_LANDSCAPE]) {
    const app = await open(ENTRY, size);
    await launched(app);
    await app.waitFor(row("ses_fx_idle"));
    expect(app.shows("id:sidebar-frame")).toBe(true);
    expect(app.count("id:sidebar-close")).toBe(0);
    const kebab = app.layout("id:sidebar-session-kebab-ses_fx_idle")!;
    expect([kebab.width, kebab.height]).toEqual([32, 32]);
    expect(app.count("id:sidebar-workspace-timestamp")).toBeGreaterThan(0);
    expect(app.count(`${row("ses_fx_idle")} >> id:sidebar-workspace-status-chip`)).toBe(1);
    await app.press(row("ses_fx_review"));
    await app.waitUntil(() => route(app).includes('"sessionId":"ses_fx_review"'));
    app.dispose();
  }
  const split = await open(ENTRY, IPAD_SPLIT);
  await openDrawer(split);
  expect(split.shows("id:sidebar-close")).toBe(true);
  split.dispose();
});

test("iPad (wide, touch): Rename from the row's menu opens the rename sheet too", async () => {
  const app = await open(ENTRY, IPAD_PORTRAIT);
  await launched(app);
  await app.waitFor(row("ses_fx_idle"));
  await app.press("id:sidebar-session-kebab-ses_fx_idle");
  await app.waitFor("id:sidebar-workspace-menu-rename-ses_fx_idle");
  await app.press("id:sidebar-workspace-menu-rename-ses_fx_idle");
  await app.waitFor("id:sidebar-session-rename-modal-ses_fx_idle-input");
  expect(app.count("id:sidebar-session-rename-ses_fx_idle")).toBe(0);
  app.dispose();
});

test("Android phone: a cold start into the new-session composer opens the drawer once hosts are ready", async () => {
  const app = await open(ENTRY, ANDROID);
  await launched(app);
  // revealColdSidebar: a compact cold launch with no launch target lands on
  // the composer with the session list open over it.
  await app.waitUntil(() => drawerOpen(app));
  await app.waitFor(row("ses_fx_idle"));
  app.dispose();
});

test("compact Mac window: a cold start into the composer opens the drawer", async () => {
  using app = await open(ENTRY, { clock: {}, platform: "macos", width: 500, height: 850 });
  await app.waitUntil(() => drawerOpen(app));
  await app.waitFor(row("ses_fx_idle"));
});

test("Android phone: a cold start into a remembered chat keeps the drawer closed", async () => {
  const app = await open(ENTRY, {
    ...ANDROID,
    storage: { "@hoorse:app/last-route": JSON.stringify({ kind: "session", hostId: "local", sessionId: "ses_fx_idle" }) },
  });
  await launched(app);
  await app.waitFor("id:mobile-panel-agent");
  await app.wait(300);
  expect(drawerOpen(app)).toBe(false);
  app.dispose();
});
