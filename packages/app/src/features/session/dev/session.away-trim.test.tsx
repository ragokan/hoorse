// A chat left scrolled up into its older history keeps its rows from there down while no screen shows it
// (SessionTimeline.trim, the reading place agent-stream-view.tsx names as it leaves): going back shows the same
// place at once. Each message page read here waits a second, so a read on the way back would show the restore
// overlay or the older-history spinner.
//   nsh test src/features/session/dev/session.away-trim.test.tsx
import { type App, expect, open, test } from "nsh/test";
import { fixtureIds } from "../../../core/fixtures";

const ROUTE_KEY = "@hoorse:dev/session-route";
const SIDEBAR_KEY = "@hoorse:dev/session-sidebar";
const SYNC_KEY = "@hoorse:dev/session-sync";
const FIRST = "Where are webhook deliveries queued?";
// The long chat's last short early turn: older than its newest page of 20 messages.
const PLACE = "Any alerts on queue depth?";
const row = (id: string) => `id:sidebar-session-row-${id}`;

/** How far below the stream's top PLACE is, or null when it is not in the stream's viewport. */
function placeTop(app: App): number | null {
  const list = app.layout("id:agent-stream-list");
  const view = app.layout(`text:${PLACE}`);
  if (!list || !view || view.hidden) return null;
  const top = view.y - list.y;
  return top >= 0 && top + view.height <= list.height ? top : null;
}

async function openChat(app: App, id: string) {
  await app.press(row(id));
  await app.waitFor("id:session-screen");
  await app.wait(300);
}

test("a chat left scrolled up into its older history shows the same place at once when you go back", async () => {
  using app = await open("./Entry.tsx", { clock: {},
    platform: "macos",
    width: 1280,
    height: 760,
    storage: { [ROUTE_KEY]: fixtureIds.longTimeline, [SIDEBAR_KEY]: "1", [SYNC_KEY]: "1000" },
  });
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 20_000 });
  await app.waitUntil(() => app.count("id:agent-loading-toast") === 0, { timeout: 20_000 });
  // Back to the chat's start (its older pages load), then down until PLACE reads at the top.
  for (let step = 0; step < 60 && !app.shows(`text:${FIRST}`); step++) {
    await app.scroll("id:agent-stream-list", -500).catch(() => app.wait(300));
    await app.wait(100);
  }
  expect(app.shows(`text:${FIRST}`)).toBe(true);
  for (let step = 0; step < 60; step++) {
    const top = placeTop(app);
    if (top !== null && top < 120) break;
    await app.scroll("id:agent-stream-list", top !== null && top < 400 ? 60 : 150).catch(() => {});
    await app.wait(80);
  }
  await app.wait(500);
  expect(placeTop(app)).not.toBeNull();

  await openChat(app, fixtureIds.idle);
  await openChat(app, fixtureIds.longTimeline);
  let read = false;
  for (let wait = 0; wait < 30; wait++) {
    if (app.count("id:reading-restoration-overlay") > 0 || app.count("id:load-older-history-spinner") > 0) read = true;
    await app.wait(50);
  }
  expect(read).toBe(false);
  expect(placeTop(app)).not.toBeNull();
}, 60_000);