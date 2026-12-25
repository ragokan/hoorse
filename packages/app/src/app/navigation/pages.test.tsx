// The main column's pages (navigation/screens.tsx MainSlot, NavStack): Settings opens over the page it was opened
// from, which stays mounted under it, so closing Settings shows that page as it was left; a covered page's shortcuts
// stay off; on a phone the Settings list keeps its scroll across a page and Back.
//   nsh test src/app/navigation/pages.test.tsx
import { type App, expect, open, test } from "nsh/test";
import { FOLDERS, fixtureIds } from "../../core/fixtures";
import { warmUp } from "../../testing/warm-up";

const SESSION_ENTRY = "../../features/session/dev/Entry.tsx";
const SETTINGS_ENTRY = "../../features/settings/dev/Entry.tsx";
const MAC = { clock: {}, platform: "macos" as const, width: 1280, height: 900 };
const IPAD = { platform: "ios" as const, width: 834, height: 1194, safeArea: { top: 24, bottom: 20 } };
const LONG_TAIL = "text:Finish the loop conversion and run the whole suite.";

await warmUp(SESSION_ENTRY, MAC);
await warmUp(SETTINGS_ENTRY, { platform: "android", width: 412, height: 640, safeArea: { top: 24, bottom: 24 } });

async function longSession(): Promise<App> {
  const app = await open(SESSION_ENTRY, MAC);
  await app.waitFor("id:session-screen");
  await app.waitFor(LONG_TAIL);
  return app;
}

test("closing Settings shows the session it opened over as it was: not mounted again, its Find bar still open", async () => {
  using app = await longSession();
  await app.keyboard.press("mod+f");
  await app.waitFor("id:chat-find");
  await app.keyboard.press("mod+,");
  await app.waitFor("id:route-settings");
  await app.wait(100);
  const before = app.workCounts();
  await app.keyboard.press("mod+,");
  await app.waitFor("id:route-session");
  await app.wait(100);
  // N43 alone: 328/194; the rest is beta's Settings teardown and the timeline's re-layout on reveal
  // (see beta-INTEGRATION.md).
  const after = app.workCounts();
  expect(after.mountItems - before.mountItems).toBeLessThanOrEqual(1_400);
  expect(after.layouts - before.layouts).toBeLessThanOrEqual(1_300);
  expect(app.count("id:chat-find")).toBe(1);
});

// Mac and iPad keep the last two session screens (navigation/screens.tsx SessionPages): one shown again is the same
// screen, as it was left.
const SIDEBAR = { "@hoorse:dev/session-sidebar": "1" };
const STREAMED = "@hoorse:dev/session-streamed";
const FIND_COUNT = / of \d+$/;
const row = (id: string) => `id:sidebar-session-row-${id}`;

/** The long chat with the sidebar, then `sessionID` shown over it (the long one kept hidden). */
async function showOver(sessionID: string, size: typeof MAC | typeof IPAD = MAC): Promise<App> {
  const app = await open(SESSION_ENTRY, { clock: {}, ...size, storage: SIDEBAR });
  await app.waitFor(LONG_TAIL);
  await app.press(row(sessionID));
  await app.waitFor(LONG_TAIL, { state: "gone" });
  await app.wait(100);
  return app;
}

/** Streams `turns` turns into `sessionID` and waits for the last to end. */
async function streamInto(app: App, sessionID: string, turns: number, reply?: string) {
  await app.host.send("dev.session-stream", { sessionID, turns, reply });
  await app.waitUntil(() => (app.storage() as Record<string, string>)[STREAMED] === `${sessionID}:${turns}`, { timeout: 30_000 });
  await app.wait(100);
}

test("a session shown again comes back kept: its screen is not built again", async () => {
  using app = await showOver(fixtureIds.idle);
  const before = app.workCounts();
  await app.press(row(fixtureIds.longTimeline));
  await app.waitFor(LONG_TAIL);
  await app.wait(100);
  const after = app.workCounts();
  expect(after.ops - before.ops).toBeLessThanOrEqual(1_000);
});

test("a session shown again comes back as it was left: its Find bar still open on its query", async () => {
  using app = await open(SESSION_ENTRY, { ...MAC, storage: SIDEBAR });
  await app.waitFor(LONG_TAIL);
  await app.keyboard.press("mod+f");
  await app.type("id:chat-find-input", "jitter");
  await app.waitUntil(() => app.texts().some((text) => FIND_COUNT.test(text)));
  const count = app.texts().find((text) => FIND_COUNT.test(text));
  await app.press(row(fixtureIds.idle));
  await app.waitFor("id:chat-find", { state: "gone" });
  await app.press(row(fixtureIds.longTimeline));
  await app.waitFor("id:chat-find");
  expect(app.texts().find((text) => FIND_COUNT.test(text))).toBe(count);
});

test("the chat before the last one is kept, the one before that leaves: shown again, it is built anew", async () => {
  using app = await showOver(fixtureIds.idle);
  await app.keyboard.press("mod+f");
  await app.waitFor("id:chat-find");
  await app.press(row(fixtureIds.longTimeline));
  await app.waitFor(LONG_TAIL);
  await app.press(row(fixtureIds.idle));
  await app.waitFor("id:chat-find");
  await app.press(row(fixtureIds.longTimeline));
  await app.waitFor(LONG_TAIL);
  await app.press(row(fixtureIds.readyToReview));
  await app.waitFor(LONG_TAIL, { state: "gone" });
  await app.press(row(fixtureIds.idle));
  await app.wait(300);
  expect(app.count("id:chat-find")).toBe(0);
  await app.keyboard.press("mod+f");
  await app.waitFor("id:chat-find");
});

// Going back to a kept chat focuses its composer on the Mac, where the keyboard is the user's to raise. On the iPad (a
// touch layout) it doesn't: the software keyboard would take half the screen. The long chat's composer is the first kept.
const LONG_COMPOSER = "id:message-input >> nth=0";

test("the Mac: a kept chat shown again takes the composer's focus", async () => {
  using app = await showOver(fixtureIds.idle);
  await app.press(row(fixtureIds.longTimeline));
  await app.waitFor(LONG_TAIL);
  await app.keyboard.press("z");
  expect(app.value(LONG_COMPOSER)).toBe("z");
});

test("the iPad: a kept chat shown again does not take the composer's focus, so no keyboard comes up", async () => {
  using app = await showOver(fixtureIds.idle, IPAD);
  await app.press(row(fixtureIds.longTimeline));
  await app.waitFor(LONG_TAIL);
  await app.keyboard.press("z");
  expect(app.value(LONG_COMPOSER)).toBe("");
});

const CALL_COUNTS = "@hoorse:dev/session-call-counts";
type DemandCounts = { status: Record<string, number>; mcp: Record<string, number> };
function demandCounts(app: App): DemandCounts {
  const raw = (app.storage() as Record<string, string>)[CALL_COUNTS];
  return raw ? (JSON.parse(raw) as DemandCounts) : { status: {}, mcp: {} };
}

test("a kept hidden session stops its status poll and MCP retention, and reads again when shown", async () => {
  using app = await showOver(fixtureIds.idle);
  await app.wait(250);
  const harbor = FOLDERS.harbor;
  const hidden = demandCounts(app);
  const hiddenStatus = hidden.status[harbor] ?? 0;
  const hiddenMcp = hidden.mcp[harbor] ?? 0;
  // Past one 2-second probe: the hidden kept screen (in harbor) sends none.
  await app.wait(2600);
  expect(demandCounts(app).status[harbor] ?? 0).toBe(hiddenStatus);
  // An MCP change in the hidden screen's folder does not re-read its policy.
  await app.host.send("dev.session-emit", { type: "rpc.opencode-improved.mcp.changed", data: { directory: harbor } });
  await app.wait(150);
  expect(demandCounts(app).mcp[harbor] ?? 0).toBe(hiddenMcp);
  // Shown again, it refreshes before the next 2-second probe and re-retains its MCP folder.
  await app.press(row(fixtureIds.longTimeline));
  await app.waitFor(LONG_TAIL);
  await app.waitUntil(() => (demandCounts(app).status[harbor] ?? 0) > hiddenStatus, { timeout: 1500 });
  await app.host.send("dev.session-emit", { type: "rpc.opencode-improved.mcp.changed", data: { directory: harbor } });
  await app.waitUntil(() => (demandCounts(app).mcp[harbor] ?? 0) > hiddenMcp, { timeout: 1000 });
});

// One turn (about 40 streamed parts): 2.6k ops with the chat kept hidden, 2.0k with it not mounted; 4.5k when its
// header's Side chat button, composer and prompt rail re-ran for each part.
test("a kept session streaming while hidden does no work for each streamed part", async () => {
  using app = await showOver(fixtureIds.idle);
  await app.press(row(fixtureIds.longTimeline));
  await app.waitFor(LONG_TAIL);
  await app.wait(100);
  const before = app.workCounts();
  await streamInto(app, fixtureIds.idle, 1);
  const after = app.workCounts();
  expect(after.ops - before.ops).toBeLessThanOrEqual(3_500);
});

test("a kept session leaves once its chat grows a page while hidden: shown again, it is built anew", async () => {
  using app = await showOver(fixtureIds.idle);
  await app.keyboard.press("mod+f");
  await app.type("id:chat-find-input", "Done");
  await app.press(row(fixtureIds.longTimeline));
  await app.waitFor(LONG_TAIL);
  // A few messages more: still kept, its Find bar open.
  await streamInto(app, fixtureIds.idle, 2, "Done.");
  await app.press(row(fixtureIds.idle));
  await app.waitFor("text:Streamed turn 2");
  expect(app.count("id:chat-find")).toBe(1);
  await app.press(row(fixtureIds.longTimeline));
  await app.waitFor(LONG_TAIL);
  // A page more (20 messages): it left, so it comes back without the Find bar.
  await streamInto(app, fixtureIds.idle, 12, "Done.");
  await app.press(row(fixtureIds.idle));
  await app.waitFor("text:Streamed turn 12");
  expect(app.count("id:chat-find")).toBe(0);
});

test("the session under Settings takes none of its shortcuts", async () => {
  using app = await longSession();
  await app.keyboard.press("mod+,");
  await app.waitFor("id:route-settings");
  await app.keyboard.press("mod+f");
  await app.wait(100);
  await app.keyboard.press("mod+,");
  await app.waitFor("id:route-session");
  await app.wait(100);
  expect(app.count("id:chat-find")).toBe(0);
});

test("phone: the Settings list keeps its scroll across a page and Android Back", async () => {
  using app = await open(SETTINGS_ENTRY, { clock: {},
    platform: "android",
    width: 412,
    height: 640,
    safeArea: { top: 24, bottom: 24 },
    storage: { "@hoorse:dev/settings-route": JSON.stringify({ kind: "settings", page: "" }) },
  });
  await app.waitFor("id:settings-compact-body");
  const anchor = "id:settings-host-section-devices";
  const top = app.layout(anchor)!.y;
  await app.scroll("id:settings-compact-body", 200);
  await app.waitUntil(() => (app.layout(anchor)?.y ?? top) < top);
  const scrolled = app.layout(anchor)!.y;
  await app.press("id:settings-section-about");
  await app.waitFor("id:settings-about-app-version");
  await app.back();
  await app.waitFor("id:settings-about-app-version", { state: "gone" });
  await app.waitFor("id:settings-sidebar");
  expect(app.layout(anchor)?.y).toBe(scrolled);
});
