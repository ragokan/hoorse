// The side panel's tab row over the integrated app (dev/FixtureApp.tsx): a session tab's status mark on its
// glyph. Over the session frame (session/dev/Entry.tsx): the strip brings a tab that becomes selected fully
// into view, follows that tab as its own title grows until the user scrolls, and otherwise stays where it is.
//   nsh test src/features/panel/dev/tab-row.test.tsx
import { type App, expect, open, test } from "nsh/test";
import { fixtureIds, FOLDERS } from "../../../core/fixtures";
import { warmUp } from "../../../testing/warm-up";

const FIXTURE_APP = "../../../../dev/FixtureApp.tsx";
const WINDOW = { platform: "macos" as const, width: 1440, height: 900 };
const CHILD = "Subagent: scan npm licenses";
const SESSION = "../../session/dev/Entry.tsx";
const PHONE = { platform: "android" as const, width: 360, height: 800, safeArea: { top: 24, bottom: 24 } };
const PANELS_KEY = "@hoorse:app/side-panel";
const ROUTE_KEY = "@hoorse:dev/session-route";
const FIXTURE_KEY = "@hoorse:dev/session-fixture";
const REVEALS_KEY = "@hoorse:dev/reveals";
const PLUS = "id:side-panel-new-tab";
const CLOSE_SIDE_CHAT = "label:Close Side chat";
const LAST = "a-much-longer-file-name-than-fits.ts";
/** The column at its narrowest, where four tabs are wider than the strip in every engine's text widths. */
const NARROW = { [PANELS_KEY]: JSON.stringify({ version: 1, width: 320, panels: {} }) };

await warmUp(SESSION, WINDOW);

async function session(size: typeof WINDOW | typeof PHONE, options: { entry?: string; storage?: Record<string, string>; reducedMotion?: boolean } = {}): Promise<App> {
  const { entry = SESSION, storage, ...rest } = options;
  const app = await open(entry, { ...size, ...rest, storage: { ...NARROW, ...storage } });
  await app.waitFor("id:session-screen", { timeout: 10_000 });
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 10_000 });
  return app;
}

async function openPanel(app: App) {
  await app.press("id:side-panel-toggle");
  await app.waitFor(PLUS);
}

/** A fourth tab after Files, Git and Work: more than the strip holds. */
async function newSideChat(app: App) {
  await app.press(PLUS);
  await app.waitFor("id:side-panel-new-side-chat");
  await app.waitUntil(() => app.enabled("id:side-panel-new-side-chat"));
  await app.press("id:side-panel-new-side-chat");
  await app.waitFor("id:side-chat-session");
  await app.waitFor(CLOSE_SIDE_CHAT);
}

/** Titles the newest Side chat, as its first message does. */
async function nameSideChat(app: App, title: string) {
  await app.host.send("dev.fork-title", { title });
  await app.waitFor(`role:tab[${title}]`);
}

/** `selector` shows whole in the strip, left of "+". */
async function expectWhole(app: App, selector: string) {
  await app.wait(50);
  const box = app.layout(selector)!;
  expect(box.clipped).toBe(false);
  expect(box.x + box.width).toBeLessThanOrEqual(app.layout(PLUS)!.x);
}

/** Where the strip stands: its first tab's left edge in the panel's tab bar. */
const offset = (app: App, bar = "id:side-panel-tab-bar") => app.layout("role:tab[Files]")!.x - app.layout(bar)!.x;

for (const [where, size] of [["the column", WINDOW], ["the phone's sheet", PHONE]] as const) {
  test(`${where}: a new tab in a full strip comes fully into view, its close clear of "+" and pressable`, async () => {
    using app = await session(size);
    await openPanel(app);
    await newSideChat(app);
    await expectWhole(app, CLOSE_SIDE_CHAT);
    // Its name arrives with its first message and widens the tab.
    const named = "Rework the retry backoff with full jitter";
    await nameSideChat(app, named);
    await expectWhole(app, `label:Close ${named}`);
    await app.press(`label:Close ${named}`);
    await app.waitUntil(() => app.count("id:side-chat-session") === 0);
  });
}

test("after the user's own scroll a title change leaves the strip, until the next selection", async () => {
  using app = await session(WINDOW);
  await openPanel(app);
  await newSideChat(app);
  await app.scroll("id:side-panel-tab-row", -1000);
  const byHand = offset(app);
  await nameSideChat(app, "Retry backoff");
  await app.wait(50);
  expect(offset(app)).toBe(byHand);
  // To Files, then "previous" wraps to the Side chat: selected anew, its title is followed again.
  await app.keyboard.press("mod+shift+e");
  await app.keyboard.press("mod+shift+[");
  await expectWhole(app, "label:Close Retry backoff");
  await nameSideChat(app, "Retry backoff jitter");
  await expectWhole(app, "label:Close Retry backoff jitter");
});

test("a title that grows on a tab out of view, not the selected one, leaves the strip", async () => {
  using app = await session(WINDOW);
  await openPanel(app);
  await newSideChat(app);
  await app.keyboard.press("mod+shift+e");
  await app.wait(50);
  const atFiles = offset(app);
  await nameSideChat(app, "Rework the retry backoff with full jitter");
  await app.wait(50);
  expect(offset(app)).toBe(atFiles);
});

test("a wheel over the strip is the user's scroll too", async () => {
  using app = await session(WINDOW);
  await openPanel(app);
  await newSideChat(app);
  // Headless only: a native run has no wheel step.
  await app.wheel("id:side-panel-tab-row", { x: -30 });
  const byHand = offset(app);
  await nameSideChat(app, "Rework the retry backoff with full jitter");
  await app.wait(50);
  expect(offset(app)).toBe(byHand);
  expect(app.layout("label:Close Rework the retry backoff with full jitter")!.clipped).toBe(true);
});

test("a tab in view leaves the strip where it is; a cut one scrolls it only as far as needed", async () => {
  using app = await session(WINDOW);
  await openPanel(app);
  const atStart = offset(app);
  await newSideChat(app);
  await expectWhole(app, CLOSE_SIDE_CHAT);
  const atEnd = offset(app);
  expect(atEnd).toBeLessThan(atStart);
  await app.press("role:tab[Work]");
  await app.wait(50);
  expect(offset(app)).toBe(atEnd);
  // Files is cut at the left: it comes to the strip's edge, no further.
  await app.keyboard.press("mod+shift+e");
  await app.wait(50);
  expect(app.layout("role:tab[Files]")!.clipped).toBe(false);
  expect(offset(app)).toBe(0);
  // Selected already, scrolled away by hand: opening it again brings it back, as does pressing a cut one.
  await app.scroll("id:side-panel-tab-row", 500);
  expect(app.layout("role:tab[Files]")!.clipped).toBe(true);
  await app.keyboard.press("mod+shift+e");
  await app.wait(50);
  expect(offset(app)).toBe(0);
  await app.scroll("id:side-panel-tab-row", 20);
  await app.press("role:tab[Files]");
  await app.wait(50);
  expect(app.layout("role:tab[Files]")!.clipped).toBe(false);
});

test("a tab opened from a closed column is in view; closing and opening the column alone keeps the user's scroll", async () => {
  using app = await session(WINDOW);
  await openPanel(app);
  await newSideChat(app);
  await expectWhole(app, CLOSE_SIDE_CHAT);
  await app.press("id:side-panel-toggle");
  await app.waitFor(PLUS, { state: "gone" });
  await app.keyboard.press("mod+shift+e");
  await app.waitFor(PLUS);
  await app.wait(50);
  expect(app.layout("role:tab[Files]")!.clipped).toBe(false);
  await app.scroll("id:side-panel-tab-row", 500);
  const byHand = offset(app);
  await app.press("id:side-panel-toggle");
  await app.waitFor(PLUS, { state: "gone" });
  await app.press("id:side-panel-toggle");
  await app.waitFor(PLUS);
  await app.wait(50);
  expect(offset(app)).toBe(byHand);
});

test("a selection made while the column stays closed comes into view when it opens", async () => {
  // Two Side chats of this session, restored from the host; another device closes the selected one.
  using app = await session(WINDOW, { storage: { [ROUTE_KEY]: fixtureIds.idle, [FIXTURE_KEY]: JSON.stringify({ nestedSideChat: true }) } });
  await openPanel(app);
  await app.waitUntil(() => app.count("role:tab") === 4);
  // From Files, "previous" wraps to the last tab; then the user scrolls back to the start.
  await app.keyboard.press("mod+shift+[");
  await app.wait(50);
  await app.scroll("id:side-panel-tab-row", -1000);
  const neighbour = "label:Close Prototype the spectrum view";
  await app.press("id:side-panel-toggle");
  await app.waitFor(PLUS, { state: "gone" });
  const listed = { "opencode-improved": { v: 1, sessionID: fixtureIds.idle, rev: 2, sideChats: [fixtureIds.done] } };
  await app.host.send("dev.session-emit", { type: "session.metadata.updated", data: { sessionID: fixtureIds.idle, metadata: listed } });
  await app.wait(100);
  await app.press("id:side-panel-toggle");
  await app.waitFor(PLUS);
  await app.waitFor("role:tab[Benchmark FFT backends]", { state: "gone" });
  await expectWhole(app, neighbour);
});

test("a restored panel shows its selected tab whole; a title change, another tab closing and a resize leave the user's scroll", async () => {
  const file = (id: string, path: string) => ({ id, target: { kind: "file", path } });
  const panel = {
    tabs: [file("t1", "a.ts"), { id: "t2", target: { kind: "session", hostId: "local", sessionID: fixtureIds.childRunning } }, file("t3", LAST)],
    activeTabId: "t3",
    previewTabId: null,
    open: true,
  };
  const key = ["local", FOLDERS.harbor, fixtureIds.longTimeline].join("\u0000");
  // The default width, where "a.ts" shows whole at the strip's start: a native run scrolls a cut target into view
  // before it hovers or presses it.
  using app = await session(WINDOW, { storage: { [PANELS_KEY]: JSON.stringify({ version: 1, width: 400, panels: { [key]: panel } }) } });
  await app.waitFor(`label:Close ${LAST}`);
  await expectWhole(app, `label:Close ${LAST}`);

  // Before any scroll of the user's: another tab's title pushes the selected one, and a narrower panel cuts
  // it, yet neither scrolls.
  const rename = async (title: string) => {
    await app.host.send("dev.session-emit", { type: "session.renamed", data: { sessionID: fixtureIds.childRunning, title } });
    await app.waitFor(`role:tab[${title}]`);
    await app.wait(50);
  };
  await rename("Scan");
  const revealed = offset(app);
  await rename("Scan every npm license again");
  await app.drag("label:Resize side panel", { x: 40 });
  await app.wait(50);
  expect(offset(app)).toBe(revealed);
  expect(app.layout(`label:Close ${LAST}`)!.clipped).toBe(true);
  await app.drag("label:Resize side panel", { x: -40 });

  await app.scroll("id:side-panel-tab-row", -1000);
  const byHand = offset(app);
  await rename("Scan npm licenses");
  expect(offset(app)).toBe(byHand);
  await app.hover("role:tab[a.ts]");
  await app.press("label:Close a.ts");
  await app.waitFor("role:tab[a.ts]", { state: "gone" });
  expect(offset(app)).toBe(byHand);
  await app.drag("label:Resize side panel", { x: 40 });
  await app.wait(50);
  expect(offset(app)).toBe(byHand);
});

for (const reducedMotion of [false, true]) {
  test(`a tab selected in a showing strip scrolls ${reducedMotion ? "at once with Reduce Motion" : "with motion"}; a strip that appears is already there`, async () => {
    using app = await session(WINDOW, { entry: "./RevealEntry.tsx", reducedMotion });
    const asked = () => (JSON.parse(app.storage()[REVEALS_KEY] ?? "[]") as { horizontal?: string; animated?: boolean }[]).filter((reveal) => reveal.horizontal === "nearest");
    await openPanel(app);
    await app.wait(50);
    expect(asked().map((reveal) => reveal.animated)).toEqual([false]);
    await newSideChat(app);
    await app.wait(50);
    expect(asked().at(-1)!.animated).toBe(!reducedMotion);
  });
}

test("a title that grew while the column was closed is in view when it opens, without motion", async () => {
  using app = await session(WINDOW, { entry: "./RevealEntry.tsx" });
  await openPanel(app);
  await newSideChat(app);
  await app.press("id:side-panel-toggle");
  await app.waitFor(PLUS, { state: "gone" });
  const named = "Rework the retry backoff with full jitter";
  await app.host.send("dev.fork-title", { title: named });
  await app.wait(100);
  const before = (JSON.parse(app.storage()[REVEALS_KEY]!) as unknown[]).length;
  await openPanel(app);
  await expectWhole(app, `label:Close ${named}`);
  const asked = (JSON.parse(app.storage()[REVEALS_KEY]!) as { animated?: boolean }[]).slice(before);
  expect(asked.map((reveal) => reveal.animated)).toEqual([false]);
});

test("a running subagent opened in the side panel: its tab's glyph carries the running ring", async () => {
  using app = await open(FIXTURE_APP, WINDOW);
  await app.waitFor("id:sidebar-session-row-ses_fx_parent");
  await app.press("id:sidebar-session-row-ses_fx_parent");
  await app.waitFor("id:subagents-track-header");
  await app.press("id:subagents-track-header");
  await app.waitFor("id:subagents-track-row-ses_fx_child_running");
  await app.press("id:subagents-track-row-ses_fx_child_running");
  await app.waitFor(`role:tab[${CHILD}]`);
  const tab = `role:tab[${CHILD}]`;
  // The kind's `status` (sessionActivityState: running) reaches the row as the ring, past the glyph's corner.
  await app.waitFor(`${tab} >> label:Agent running`);
  const ring = app.layout(`${tab} >> label:Agent running`)!;
  const tabBox = app.layout(tab)!;
  expect(ring.width).toBe(14);
  expect(ring.x).toBeGreaterThan(tabBox.x);
  // Files, the fixed tab, has no activity.
  expect(app.count("role:tab[Files] >> label:Agent running")).toBe(0);
});
