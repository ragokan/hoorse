// Headless checks of the session and its timeline on touch layouts (docs/mobile.md): an Android phone, an
// iPad portrait and landscape (wide, touch), and an iPad in Split View (compact). Device rendering is in
// mobile.screens.test.tsx.
//   nsh test src/features/session/dev/mobile.test.tsx
import { type App, expect, open, test } from "nsh/test";
import { COMPACT_PHONE_HEADER_HEIGHT } from "../../../app/constants";
import { warmUp } from "../../../testing/warm-up";
import { FOLDERS, fixtureIds } from "../../../core/fixtures";
import { LONG_REPLY_END, MEDIA_IMAGES, TIMELINE_FIXTURE_IDS } from "../../timeline/dev/fixture";
import { compactToolImageTile } from "../../timeline/logic/tool-image-tile";
import { rowIconRunHitSlop } from "../../../ui";
import { FLOATING_HEADER_FADE_OVERHANG } from "../header";

const ENTRY = "./Entry.tsx";
const TIMELINE_ENTRY = "../../timeline/dev/Entry.tsx";
const ROUTE_KEY = "@hoorse:dev/session-route";
const FIXTURE_KEY = "@hoorse:dev/session-fixture";
const DRAWER_PROBE_KEY = "@hoorse:dev/session-drawer-probe";
const DOWNLOADS_KEY = "@hoorse:dev/session-downloads";
const DOWNLOADS_RECORD_KEY = "@hoorse:dev/session-downloads-record";
const ANDROID = { clock: {}, platform: "android" as const, width: 412, height: 915, safeArea: { top: 24, bottom: 24 } };
const IPAD_PORTRAIT = { platform: "ios" as const, width: 834, height: 1194, safeArea: { top: 24, bottom: 20 } };
const IPAD_LANDSCAPE = { platform: "ios" as const, width: 1194, height: 834, safeArea: { top: 24, bottom: 20 } };
const IPAD_SPLIT = { platform: "ios" as const, width: 375, height: 1194, safeArea: { top: 24, bottom: 20 } };
const ANDROID_TABLET = { ...ANDROID, width: 1194, height: 834 };
type Size = typeof ANDROID | typeof IPAD_PORTRAIT;
const LAST_PROMPT = "text:Finish the loop conversion and run the whole suite.";

await warmUp(ENTRY, { ...ANDROID, storage: { [ROUTE_KEY]: fixtureIds.longTimeline } });
await warmUp(TIMELINE_ENTRY, ANDROID);

async function openSession(size: Size, sessionId: string = fixtureIds.longTimeline, storage: Record<string, string> = {}): Promise<App> {
  const app = await open(ENTRY, { clock: {}, ...size, storage: { [ROUTE_KEY]: sessionId, ...storage } });
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 10_000 });
  await app.waitFor("id:session-header", { timeout: 10_000 });
  return app;
}

/** The phone drawer rests open: its panel is drawn, and it fades out once it settles closed. */
const drawerOpen = (app: App) => (app.viewStyle("id:mobile-panel-agent-list")?.effectiveOpacity ?? 0) > 0.5;

const box = (app: App, selector: string) => app.layout(selector)!;
/** The last view `selector` names (`nth=` counts from the start only). */
const last = (app: App, selector: string) => `${selector} >> nth=${app.count(selector) - 1}`;

/** How many views run 8 pt wide down the whole right edge of the transcript's list: nsh's own scroll bar
 * (`scrollbar={SCROLLBAR_THEME}`), which no selector names, so this walks the view ids, a few hundred per call. */
async function overlayBars(app: App): Promise<number> {
  const list = box(app, "id:agent-stream-list");
  let bars = 0;
  for (let id = 1, misses = 0; misses < 1500; id++) {
    if (id % 300 === 0) await app.wait(1);
    const view = app.layout(`view:${id}`);
    if (!view) {
      misses++;
      continue;
    }
    misses = 0;
    if (view.width === 8 && Math.abs(view.x + 8 - list.x - list.width) < 1 && Math.abs(view.height - list.height) < 1) bars++;
  }
  return bars;
}

// nsh's bar is a sticky cell of the list; Android forgets a removed list's sticky cells and effects (nsh #6028,
// fixed in #6031). One app per test, with 90 s: the walk reads about 3,200 views and every read places the whole tree
// where its transforms draw it, 10 s per app on a quiet host and over 30 s on a loaded one.
test("android draws the overlay bar in the transcript", async () => {
  using phone = await openSession(ANDROID);
  await phone.waitFor(LAST_PROMPT);
  expect(await overlayBars(phone)).toBe(1);
}, 90_000);

test("the Mac draws the overlay bar in the transcript", async () => {
  using mac = await open(ENTRY, { clock: {}, platform: "macos", width: 1100, height: 800, storage: { [ROUTE_KEY]: fixtureIds.longTimeline } });
  await mac.waitFor(LAST_PROMPT);
  expect(await overlayBars(mac)).toBe(1);
}, 90_000);

for (const size of [ANDROID, IPAD_SPLIT]) {
  test(`${size.platform} ${size.width}×${size.height}: the compact header floats over the transcript behind its fade`, async () => {
    using app = await openSession(size);
    await app.waitFor(LAST_PROMPT);
    expect(app.shows("id:session-header >> id:compact-header")).toBe(true);
    expect(app.shows("id:session-header >> id:header-menu-button")).toBe(true);
    expect(app.shows("id:workspace-header-title")).toBe(true);
    // The project row sits under the title, on its own line.
    const title = box(app, "id:workspace-header-title");
    const project = box(app, "id:workspace-header-project-row");
    expect(project.y).toBeGreaterThanOrEqual(title.y + title.height - 1);
    // FloatingHeaderLayout: the transcript starts at the screen's top, under the header, which lies over it.
    const screen = box(app, "id:session-screen");
    const header = box(app, "id:session-header");
    const stream = box(app, "id:agent-stream");
    expect(app.count("id:floating-header")).toBe(1);
    expect(stream.y).toBe(screen.y);
    expect(header.y + header.height).toBeGreaterThan(stream.y);
    // The fade: solid under the header, then FLOATING_HEADER_FADE_OVERHANG pt that dissolve.
    const fade = box(app, "id:floating-header-fade");
    expect(fade.height).toBe(header.height + FLOATING_HEADER_FADE_OVERHANG);
    // Island buttons: the menu, New Side chat and the side panel toggle are round 44 pt touch targets.
    const menu = box(app, "id:workspace-header-menu-trigger");
    expect([menu.width, menu.height]).toEqual([44, 44]);
  });
}

for (const size of [IPAD_PORTRAIT, IPAD_LANDSCAPE]) {
  test(`ios ${size.width}×${size.height}: the wide header stays stacked above the transcript`, async () => {
    using app = await openSession(size);
    await app.waitFor(LAST_PROMPT);
    expect(app.count("id:session-header >> id:compact-header")).toBe(0);
    expect(app.count("id:floating-header")).toBe(0);
    const header = box(app, "id:session-header");
    const stream = box(app, "id:agent-stream");
    expect(stream.y).toBeGreaterThanOrEqual(header.y + header.height);
  });
}

test("mac: a column narrower than 500 pt beside the docked side panel takes the compact header", async () => {
  const width = 1100;
  using app = await open(ENTRY, { clock: {},
    platform: "macos",
    width,
    height: 800,
    storage: {
      [ROUTE_KEY]: fixtureIds.longTimeline,
      "nsh.window:main": JSON.stringify({ mode: "normal", bounds: { origin: { x: 0, y: 0 }, size: { width, height: 800 } } }),
    },
  });
  await app.waitFor("id:session-header", { timeout: 10_000 });
  expect(app.count("id:session-header >> id:compact-header")).toBe(0);
  await app.press("id:side-panel-toggle");
  await app.waitFor("id:side-panel-column");
  expect(box(app, "id:session-header").width).toBeLessThan(500);
  await app.waitFor("id:session-header >> id:compact-header");
  // Closing the panel widens the column again: the desktop header comes back.
  await app.press("id:side-panel-toggle");
  await app.waitUntil(() => app.count("id:session-header >> id:compact-header") === 0);
});

test("android: a diff scrolls sideways inside its native view, and the drawer swipe opens the drawer (DiffView owns its horizontal scroll)", async () => {
  using app = await open(ENTRY, { ...ANDROID, storage: { [ROUTE_KEY]: fixtureIds.longTimeline, [DRAWER_PROBE_KEY]: "1" } });
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 10_000 });
  // The edit permission's diff, in the dock.
  await app.waitFor("id:permission-request-card >> id:diff-viewer", { timeout: 10_000 });
  const drawer = () => (app.texts().find((text) => text.startsWith("drawer:")) ?? "").slice("drawer:".length);
  expect(drawer()).toBe("agent");
  await app.drag("id:diff-viewer", { x: -120, y: 0 });
  await app.wait(300);
  // DiffView's horizontal scroll reports no offset (onScroll's x is always 0), so the TSX viewer's
  // registerScrollOffset hold is gone: the swipe opens the drawer even scrolled right.
  await app.drag("id:mobile-panel-agent", { x: 260, y: 0 });
  await app.waitUntil(() => drawer() === "agent-list");
});

/** The dev entry's in-memory downloads (`DOWNLOADS_RECORD_KEY`). */
function downloadsRecord(app: App): { written: { path: string; size: number }[]; shared: { title?: string; files?: string[] }[] } {
  return JSON.parse(app.storage()[DOWNLOADS_RECORD_KEY] ?? '{"written":[],"shared":[]}');
}

const MAC = { platform: "macos" as const, width: 1200, height: 800 };
const RELEASE_BYTES = atob(MEDIA_IMAGES.square).length;

for (const size of [ANDROID, IPAD_PORTRAIT, MAC]) {
  const native = size.platform !== "macos";
  const label = native ? "Share image" : "Save image";
  test(`${size.platform} ${size.width}×${size.height}: a tool image's ${label} ${native ? "writes it to the data folder and opens the share sheet" : "saves it into Downloads with a toast"}`, async () => {
    using app = await open(ENTRY, { clock: {},
      ...size,
      storage: {
        [ROUTE_KEY]: TIMELINE_FIXTURE_IDS.media,
        [DOWNLOADS_KEY]: native ? "share" : "save",
        ...(native ? {} : { "nsh.window:main": JSON.stringify({ mode: "normal", bounds: { origin: { x: 0, y: 0 }, size: { width: size.width, height: size.height } } }) }),
      },
    });
    if (native) await app.waitFor("id:launch-cover", { state: "gone", timeout: 10_000 });
    await app.waitFor("label:Open release.png", { timeout: 10_000 });
    await app.press("label:Open release.png");
    await app.waitFor("id:attachment-lightbox-image");
    // The native toolbar always shows (the zoomable image's toolbar, always shown there); the Mac's while the pointer is over the image.
    if (!native) await app.hover("id:attachment-lightbox");
    await app.waitFor(`label:${label}`);
    expect(app.count(`label:${native ? "Save image" : "Share image"}`)).toBe(0);
    await app.press(`label:${label}`);
    if (native) {
      // saveOrShareImage: the original's bytes, under its name, then the share sheet.
      await app.waitUntil(() => downloadsRecord(app).shared.length === 1);
      expect(downloadsRecord(app)).toEqual({
        written: [{ path: "/data/downloads/release.png", size: RELEASE_BYTES }],
        shared: [{ title: "release.png", files: ["/data/downloads/release.png"] }],
      });
    } else {
      // The web build's "Save image": the Mac's download into ~/Downloads, then the toast.
      await app.waitFor("id:download-toast");
      expect(app.texts()).toContain("Downloaded to /Users/demo/Downloads/release.png");
      expect(downloadsRecord(app)).toEqual({ written: [{ path: "/Users/demo/Downloads/release.png", size: RELEASE_BYTES }], shared: [] });
    }
    // The next page's original is too large to open: nothing to save there.
    if (!native) await app.hover("id:attachment-lightbox");
    await app.press("label:Next image");
    await app.waitFor("text:Image is too large to open");
    expect(app.count(`label:${label}`)).toBe(0);
  });
}

test("android: the compact menu is a sheet titled Agent actions; Archive leaves for a new session", async () => {
  using app = await openSession(ANDROID, fixtureIds.idle);
  await app.waitFor("id:session-composer");
  await app.press("id:workspace-header-menu-trigger");
  await app.waitFor("id:workspace-header-menu-title");
  expect(app.shows("text:Agent actions")).toBe(true);
  expect(app.shows("label:Copy folder path")).toBe(true);
  // Focus mode is off: no Exit focus mode.
  expect(app.count("id:workspace-header-exit-focus-mode")).toBe(0);
  await app.waitFor("id:workspace-header-archive-session");
  await app.press("id:workspace-header-archive-session");
  await app.waitFor("id:new-workspace-screen", { timeout: 10_000 });
  // The Archived notice sits above the new-session composer, not over it.
  await app.waitFor("id:toast");
  const notice = app.layout("id:toast")!;
  const composer = app.layout("id:message-input-surface")!;
  expect(notice.y + notice.height).toBeLessThanOrEqual(composer.y);
});

test("android: archiving the open session from the phone drawer keeps the drawer open on its archive draft", async () => {
  using app = await openSession(ANDROID, fixtureIds.idle, { "@hoorse:dev/session-sidebar": "1" });
  await app.waitFor("id:session-composer");
  await app.press("id:header-menu-button");
  await app.waitFor("id:sidebar-session-row-" + fixtureIds.idle, { timeout: 10_000 });
  await app.wait(300);
  expect(drawerOpen(app)).toBe(true);
  await app.press("id:sidebar-session-kebab-" + fixtureIds.idle);
  await app.waitFor("id:sidebar-workspace-menu-archive-" + fixtureIds.idle);
  await app.press("id:sidebar-workspace-menu-archive-" + fixtureIds.idle);
  // The archive exit replaces the open session with its project's new-session draft behind the drawer.
  await app.waitFor("id:sidebar-session-row-" + fixtureIds.idle, { state: "gone", timeout: 10_000 });
  await app.waitUntil(() => (app.storage()["@hoorse:app/last-route"] ?? "").includes('"draftId":"archive-'), { timeout: 10_000 });
  await app.waitFor("id:new-workspace-screen", { timeout: 10_000 });
  await app.wait(400);
  const last = JSON.parse(app.storage()["@hoorse:app/last-route"]!) as { kind: string; hostId: string; folder?: string; draftId?: string };
  expect([last.kind, last.hostId, last.folder]).toEqual(["new", "local", FOLDERS.aurora]);
  expect(last.draftId).toMatch(/^archive-/);
  expect(drawerOpen(app)).toBe(true);
});

test("ios iPad: the wide menu has no sheet title and no Archive", async () => {
  using app = await openSession(IPAD_PORTRAIT, fixtureIds.idle);
  await app.waitFor("id:session-composer");
  await app.press("id:workspace-header-menu-trigger");
  await app.waitFor("id:workspace-header-menu");
  expect(app.count("id:workspace-header-menu-title")).toBe(0);
  expect(app.count("id:workspace-header-archive-session")).toBe(0);
});

for (const size of [ANDROID, IPAD_SPLIT]) {
  test(`${size.platform} ${size.width}×${size.height}: a tool call opens its details in the sheet, not under the row`, async () => {
    using app = await openSession(size);
    await app.waitFor("id:tool-call-badge-header");
    await app.press(last(app, "id:tool-call-badge-header"));
    await app.waitFor("id:tool-call-sheet");
    expect(app.count("id:tool-call-badge-details")).toBe(0);
    expect(app.shows("id:tool-call-sheet-title")).toBe(true);
    // The panel is as tall as the largest snap point (95 % of the window); it rests at 60 % on a device
    // (headless layout reports the panel unmoved).
    const sheet = box(app, "id:tool-call-sheet");
    expect(Math.abs(sheet.height - size.height * 0.95)).toBeLessThan(2);
    await app.press("id:tool-call-sheet-close");
    await app.waitFor("id:tool-call-sheet", { state: "gone" });
  });
}

test("android: a running edit awaiting permission shows its proposed diff in the tool sheet", async () => {
  using app = await openSession(ANDROID);
  await app.waitFor("id:permission-request-card >> id:diff-viewer", { timeout: 10_000 });
  await app.press(last(app, "id:tool-call-badge-header"));
  await app.waitFor("id:tool-call-sheet");
  const sheet = "id:tool-call-sheet";
  expect(app.shows(`${sheet} >> id:diff-viewer`)).toBe(true);
  expect(app.count(`${sheet} >> id:diff-line:new:3`)).toBeGreaterThan(0);
  expect(app.texts()).not.toContain("No changes to display");
});

test("mac: a running edit awaiting permission shows its proposed diff under its row", async () => {
  using app = await open(ENTRY, { clock: {}, ...MAC, storage: { [ROUTE_KEY]: fixtureIds.longTimeline } });
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 10_000 });
  await app.waitFor("id:permission-request-card >> id:diff-viewer", { timeout: 10_000 });
  await app.press(last(app, "id:tool-call-badge-header"));
  await app.waitFor("id:tool-call-badge-details");
  const details = "id:tool-call-badge-details";
  expect(app.shows(`${details} >> id:diff-viewer`)).toBe(true);
  expect(app.count(`${details} >> id:diff-line:new:3`)).toBeGreaterThan(0);
  expect(app.texts()).not.toContain("No changes to display");
});

test("android: a group of calls opens them in a sheet; a call there opens the tool call sheet over it", async () => {
  using app = await openSession(ANDROID);
  const group = "id:tool-call-group >> id:tool-call-badge-header";
  await app.waitFor(group);
  await app.press(last(app, group));
  await app.waitFor("id:tool-call-group-sheet");
  expect(app.count("id:tool-call-group-details")).toBe(0);
  expect(app.shows("id:tool-call-group-sheet-summary")).toBe(true);
  const call = "id:tool-call-group-sheet-calls >> id:tool-call-badge-header";
  expect(app.count(call)).toBeGreaterThan(1);
  await app.press(`${call} >> nth=0`);
  await app.waitFor("id:tool-call-sheet");
  await app.press("id:tool-call-sheet-close");
  await app.waitFor("id:tool-call-sheet", { state: "gone" });
  await app.press("id:tool-call-group-sheet-close");
  await app.waitFor("id:tool-call-group-sheet", { state: "gone" });
});

test("ios iPad: a group of calls opens under its row", async () => {
  using app = await openSession(IPAD_PORTRAIT);
  const group = "id:tool-call-group >> id:tool-call-badge-header";
  await app.waitFor(group);
  await app.press(last(app, group));
  await app.waitFor("id:tool-call-group-details");
  expect(app.count("id:tool-call-group-sheet")).toBe(0);
});

test("ios iPad: a tool call expands in place", async () => {
  using app = await openSession(IPAD_PORTRAIT);
  await app.waitFor("id:tool-call-badge-header");
  await app.press(last(app, "id:tool-call-badge-header"));
  await app.waitFor("id:tool-call-badge-details");
  expect(app.count("id:tool-call-sheet")).toBe(0);
});

for (const size of [ANDROID, IPAD_PORTRAIT]) {
  test(`${size.platform} ${size.width}×${size.height}: no hover, so a prompt's copy row always shows; no Find, no outline rail`, async () => {
    using app = await openSession(size);
    await app.waitFor(LAST_PROMPT);
    await app.waitFor("id:user-message-trailing-row");
    expect(app.shows(last(app, "id:user-message-copy"))).toBe(true);
    await app.press(last(app, "id:tool-call-badge-header"));
    await app.keyboard.press("mod+f");
    await app.wait(200);
    expect(app.count("id:chat-find")).toBe(0);
    expect(app.count("id:chat-outline-rail")).toBe(0);
  });
}

test("android: Rewind and Copy message reach the touch floor through slop without overlapping", async () => {
  using app = await openSession(ANDROID, TIMELINE_FIXTURE_IDS.media);
  await app.waitFor("text:Write the changelog entry.");
  await app.waitUntil(() => app.count("id:rewind-menu-trigger") > 0);
  const rewind = box(app, last(app, "id:rewind-menu-trigger"));
  const copy = box(app, last(app, "id:user-message-copy"));
  expect([rewind.width, rewind.height]).toEqual([24, 24]);
  expect([copy.width, copy.height]).toEqual([22, 22]);
  // The trailing row's 8 pt gap: the outer sides reach the floor, the facing sides meet at 4 each.
  expect(copy.x - (rewind.x + rewind.width)).toBe(8);
  const rewindSlop = rowIconRunHitSlop(24, 8, "first");
  const copySlop = rowIconRunHitSlop(22, 8, "last");
  expect(rewindSlop).toEqual({ top: 10, bottom: 10, left: 10, right: 4 });
  expect(copySlop).toEqual({ top: 11, bottom: 11, left: 4, right: 11 });
  expect([rewind.height + rewindSlop.top! + rewindSlop.bottom!, copy.height + copySlop.top! + copySlop.bottom!]).toEqual([44, 44]);
  expect([rewind.width + rewindSlop.left! + rewindSlop.right!, copy.width + copySlop.left! + copySlop.right!]).toEqual([38, 37]);
  expect(rewind.x + rewind.width + rewindSlop.right!).toBeLessThanOrEqual(copy.x - copySlop.left!);
});

test("android: a sub-agent's notice puts its preview on a line of its own", async () => {
  using app = await openSession(ANDROID, "ses_tl_media");
  await app.waitFor("id:agent-message-row");
  const sender = box(app, "id:agent-message-sender >> nth=0");
  const preview = box(app, "id:agent-message-preview >> nth=0");
  // Under the sender (pulled 4 pt up into its row), on the title's 22 pt rail.
  expect(preview.y).toBe(sender.y + sender.height - 4);
  expect(preview.x).toBe(sender.x + 7);
});

test("ios iPad: a sub-agent's notice keeps its preview on the sender's line", async () => {
  using app = await openSession(IPAD_PORTRAIT, "ses_tl_media");
  await app.waitFor("id:agent-message-row");
  expect(app.count("id:agent-message-preview")).toBe(0);
  const row = box(app, "id:agent-message-row >> nth=0");
  const sender = box(app, "id:agent-message-sender >> nth=0");
  // One line: the row is as tall as its sender's line.
  expect(row.height).toBe(sender.height);
});

test("android: tool images fill the column; iPad keeps OpenCode's 132 × 88 tiles", async () => {
  using phone = await openSession(ANDROID, "ses_tl_media");
  await phone.waitFor("id:tool-image-tile");
  const gallery = box(phone, "id:tool-image-gallery >> nth=0");
  const tile = box(phone, "id:tool-image-gallery >> nth=0 >> id:tool-image-tile >> nth=0");
  const expected = compactToolImageTile(gallery.width);
  expect(tile.width).toBe(expected.width);
  expect(Math.abs(tile.height - expected.height)).toBeLessThan(1);
  expect(tile.width).toBeGreaterThan(96);
  using ipad = await openSession(IPAD_PORTRAIT, "ses_tl_media");
  await ipad.waitFor("id:tool-image-tile");
  const wide = box(ipad, "id:tool-image-gallery >> nth=0 >> id:tool-image-tile >> nth=0");
  expect([wide.width, wide.height]).toEqual([132, 88]);
});

test("android and iPad render a long reply whole; the Mac caps it", async () => {
  const storage = { [ROUTE_KEY]: TIMELINE_FIXTURE_IDS.longReply, [FIXTURE_KEY]: JSON.stringify({ longReply: true }) };
  for (const size of [ANDROID, IPAD_PORTRAIT]) {
    using app = await open(ENTRY, { clock: {}, ...size, storage });
    await app.waitFor("id:assistant-message", { timeout: 10_000 });
    await app.wait(500);
    expect(app.count("id:assistant-message-capped-notice")).toBe(0);
    expect(app.count(`text:${LONG_REPLY_END}`)).toBe(1);
  }
  // The notice is below the fold: it is counted in the tree, not waited for on screen.
  using mac = await open(ENTRY, { clock: {}, platform: "macos", width: 1200, height: 800, storage });
  await mac.waitFor("id:assistant-message", { timeout: 10_000 });
  await mac.waitUntil(() => mac.count("id:assistant-message-capped-notice") === 1, { timeout: 10_000 });
  expect(mac.count(`text:${LONG_REPLY_END}`)).toBe(0);
});

test("android: a permission card puts Deny | Accept side by side (edit) and the 3-action shell in two rows", async () => {
  using edit = await openSession(ANDROID);
  await edit.waitFor("id:permission-request-card");
  // Two actions: Deny 1 share, Accept 1.4, side by side, 8 apart.
  const eDeny = box(edit, "id:permission-request-deny");
  const eAccept = box(edit, "id:permission-request-accept");
  expect(eDeny.y).toBe(eAccept.y);
  expect(eAccept.x).toBe(eDeny.x + eDeny.width + 8);
  expect(eAccept.width).toBeGreaterThan(eDeny.width);
  // The 32 pt card buttons keep the 44 pt touch target with the Button's 6 pt vertical hit slop.
  for (const button of [eDeny, eAccept]) {
    expect(Math.round(button.height)).toBe(32);
    expect(button.height + 2 * 6).toBeGreaterThanOrEqual(44);
  }
  using shell = await openSession(ANDROID, fixtureIds.needsPermission);
  await shell.waitFor("id:permission-request-card");
  // Three actions: Deny and Allow always share the first row (each 1 share); Accept is full width under them.
  const deny = box(shell, "id:permission-request-deny");
  const always = box(shell, "id:permission-request-action-always");
  const accept = box(shell, "id:permission-request-accept");
  expect(always.y).toBe(deny.y);
  expect(always.x).toBe(deny.x + deny.width + 8);
  expect(accept.y).toBe(deny.y + deny.height + 8);
  expect(accept.x).toBe(deny.x);
  expect(accept.width).toBe(deny.width + 8 + always.width);
  for (const button of [deny, always, accept]) {
    expect(Math.round(button.height)).toBe(32);
    expect(button.height + 2 * 6).toBeGreaterThanOrEqual(44);
  }
});

test("android: the transcript's text is 14 from the edge and a pending card 8 (the mockup's .ph-tx and .pdock)", async () => {
  using pending = await openSession(ANDROID, fixtureIds.needsPermission);
  await pending.waitFor("id:permission-request-card");
  const card = box(pending, "id:permission-request-card");
  expect([card.x, card.width]).toEqual([8, ANDROID.width - 16]);
  using chat = await openSession(ANDROID);
  await chat.waitFor(LAST_PROMPT);
  await chat.waitFor("id:markdown");
  const reply = box(chat, "id:markdown >> nth=0");
  expect([reply.x, reply.width]).toEqual([14, ANDROID.width - 28]);
});

test("android: a pending card ends the transcript at its full height; the input keeps its own", async () => {
  using idle = await openSession(ANDROID, fixtureIds.idle);
  await idle.waitFor("id:message-input-surface");
  const idleInput = box(idle, "id:message-input-surface");
  for (const [id, card] of [[fixtureIds.needsAnswer, "id:question-form-card"], [fixtureIds.needsPermission, "id:permission-request-card"]] as const) {
    using app = await openSession(ANDROID, id);
    await app.waitFor(`id:agent-stream-pending-requests >> ${card}`);
    // Nothing of it is above the composer: the notices there stay empty.
    expect(app.count(`id:session-requests >> ${card}`)).toBe(0);
    expect(app.layout("id:session-requests")?.height ?? 0).toBe(0);
    // The transcript's end shows it whole, above the composer.
    const shown = box(app, card);
    expect(shown.clipped).toBe(false);
    expect(shown.y + shown.height).toBeLessThanOrEqual(box(app, "id:message-input-surface").y);
    expect(box(app, "id:message-input-surface").height).toBe(idleInput.height);
  }
});

test("ios iPad: a permission card keeps its actions in a row", async () => {
  using app = await openSession(IPAD_PORTRAIT, fixtureIds.needsPermission);
  await app.waitFor("id:permission-request-card");
  const accept = box(app, "id:permission-request-accept");
  const deny = box(app, "id:permission-request-deny");
  expect(deny.y).toBe(accept.y);
});

test("ios iPad: a question keeps its actions in the card, in a row", async () => {
  using app = await openSession(IPAD_PORTRAIT, fixtureIds.needsAnswer);
  await app.waitFor("id:question-form-card");
  const dismiss = box(app, "id:question-form-card >> id:question-form-dismiss");
  const primary = box(app, "id:question-form-card >> id:question-form-primary-action");
  expect(dismiss.y).toBe(primary.y);
});

// One app per test: each waits up to 20 s for its first native parse, so one test holding both could pass 30 s.
test("android: a code block takes the theme's Monokai Pro code colours", async () => {
  using app = await open(TIMELINE_ENTRY, ANDROID);
  await app.waitFor("text:/export function total/");
  // The sample's ```ts block takes the theme's syntax group (nsh #6065); the default theme is Monokai Pro Darker
  // (the Spectrum palette). The first block of a language shows plain until the native parse lands, hence the waitUntil.
  await app.waitUntil(() => app.spanStyle("text:export >> nth=0").color === "#fc618dff", { timeout: 20_000 });
  const string = app.spanStyle("text:\"done\"");
  expect(string.color).toBe("#fce566ff");
  expect(string.italic).toBe(false);
  expect(app.spanStyle("text:number >> nth=0").color).toBe("#5ad4e6ff");
  expect(app.spanStyle("text:0 >> nth=0").color).toBe("#948ae3ff");
  expect(app.spanStyle("text:total >> nth=0").color).toBe("#7bd88fff");
  // A parameter takes the attribute key, italic.
  const prices = app.spanStyle("text:prices >> nth=0");
  expect(prices.color).toBe("#fd9353ff");
  expect(prices.italic).toBe(true);
  const comment = app.spanStyle("text:/A typed function/");
  expect(comment.color).toBe("#8b888fff");
  expect(comment.italic).toBe(true);
});

test("macOS: a code block takes another theme's code colours", async () => {
  using mac = await open(TIMELINE_ENTRY, { clock: {},
    platform: "macos",
    width: 1100,
    height: 900,
    storage: { "@hoorse:app-settings": JSON.stringify({ theme: "monokaiPro" }) },
  });
  await mac.waitFor("text:/export function total/");
  await mac.waitUntil(() => mac.spanStyle("text:export >> nth=0").color === "#ff6188ff", { timeout: 20_000 });
  expect(mac.spanStyle("text:\"done\"").color).toBe("#ffd866ff");
  expect(mac.spanStyle("text:total >> nth=0").color).toBe("#a9dc76ff");
});

test("android: Markdown's code blocks carry the copy button on native", async () => {
  using app = await open(TIMELINE_ENTRY, ANDROID);
  await app.waitFor("id:page-markdown");
  await app.waitFor("text:/export function total/");
  // TextView's built-in copy action (always shown on touch), labelled as the port's button was.
  expect(app.count("label:Copy code")).toBeGreaterThan(0);
});

for (const tablet of [IPAD_LANDSCAPE, ANDROID_TABLET]) {
  test(`${tablet.platform} tablet: the side-panel column and focus-mode bar clear the status bar`, async () => {
    using app = await openSession(tablet);
    await app.waitFor(LAST_PROMPT);
    await app.press("id:side-panel-toggle");
    await app.waitFor("id:side-panel-column");
    const top = tablet.safeArea.top;
    expect(box(app, "id:side-panel-tab-bar").y - box(app, "id:side-panel").y).toBe(top);
    await app.keyboard.press("mod+shift+f");
    await app.waitFor("id:workspace-exit-focus-mode");
    const expectFocusInset = () => {
      const bar = box(app, "id:workspace-focus-mode-bar");
      const button = box(app, "id:workspace-exit-focus-mode");
      const rowTop = bar.y + top;
      expect(bar.height).toBe(44 + top);
      expect(button.y).toBe(Math.round(rowTop + (44 - 1 - button.height) / 2));
    };
    expectFocusInset();
    if (tablet.platform === "ios") {
      // Rotation preserves the status-bar clearance in focus mode. In Split View
      // the focus bar gives way to the compact header, which has its own inset.
      await app.setViewport(IPAD_PORTRAIT.width, IPAD_PORTRAIT.height);
      expectFocusInset();
      await app.setViewport(IPAD_SPLIT.width, IPAD_SPLIT.height);
      await app.waitFor("id:compact-header");
      await app.waitFor("id:workspace-focus-mode-bar", { state: "gone" });
      // The phone's header has no top padding of its own (the mockup's `.ph-hd`): its row sits under the status bar.
      expect(box(app, "id:compact-header").height).toBe(top + COMPACT_PHONE_HEADER_HEIGHT);
      await app.setViewport(IPAD_LANDSCAPE.width, IPAD_LANDSCAPE.height);
      await app.waitFor("id:workspace-exit-focus-mode");
      expectFocusInset();
    }
  });
}

// NSH's bottom sheet stands on the keyboard, so nothing inside it moves for the keyboard again (keyboard-shift.tsx).
const IPHONE = { platform: "ios" as const, width: 390, height: 844, safeArea: { top: 47, bottom: 34 } };
for (const size of [ANDROID, IPHONE]) {
  test(`${size.platform}: with the keyboard up, the composer ends at its top, in the session and in a side chat's sheet`, async () => {
    using app = await openSession(size);
    const KEYBOARD = 320;
    /** The composer over the raised keyboard: from its bottom to the keyboard's top, and its height. */
    const over = async (scope: string) => {
      await app.setKeyboardHeight(KEYBOARD);
      await app.wait(1000);
      const composer = box(app, `${scope}id:message-input-surface`);
      await app.setKeyboardHeight(0);
      await app.wait(1000);
      return { gap: size.height - KEYBOARD - (composer.y + composer.height), height: composer.height };
    };
    await app.waitFor("id:message-input-surface");
    const session = await over("");
    expect(session.gap).toBe(16);
    await app.waitUntil(() => app.enabled("id:side-chat-availability"));
    await app.press("id:side-chat-availability");
    await app.waitFor("id:side-chat-session >> id:message-input-surface");
    await app.wait(1000);
    // At rest the composer clears the safe area once, as the session's does: only the composer pads by it, not the sheet too.
    const [sheet, composer] = [box(app, "id:side-panel-sheet"), box(app, "id:side-chat-session >> id:message-input-surface")];
    const hidden = Math.round(size.height * 0.92) - Math.round(size.height * 0.65);
    expect(sheet.y + sheet.height - hidden - (composer.y + composer.height)).toBe(size.safeArea.bottom + 4);
    // The sheet ends a bottom inset below the keyboard's top, and the composer keeps its phone gap of 4 over that inset.
    expect(await over("id:side-chat-session >> ")).toEqual({ gap: 4, height: session.height });
  });
}

test("android: Back leaves a side chat's fullscreen composer, then closes its sheet", async () => {
  using app = await openSession(ANDROID);
  await app.waitUntil(() => app.enabled("id:side-chat-availability"));
  await app.press("id:side-chat-availability");
  const chat = "id:side-chat-session >> ";
  await app.waitFor(`${chat}id:message-input-surface`);
  await app.paste(`${chat}id:message-input`, { text: "First line\nSecond line\nThird line\n".repeat(4) });
  await app.press(`${chat}id:composer-fullscreen-enter`);
  await app.waitFor(`${chat}id:composer-fullscreen-exit`);
  await app.back();
  await app.waitFor(`${chat}id:composer-fullscreen-exit`, { state: "gone" });
  await app.wait(500);
  expect(app.shows("id:side-panel-sheet-header")).toBe(true);
  await app.back();
  await app.waitFor("id:side-panel-sheet-header", { state: "gone" });
});
