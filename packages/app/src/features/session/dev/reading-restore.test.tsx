// A chat's reading place is never stored: whatever the reader left, the app opened again shows the chat at its bottom.
// (Within a run it is kept in memory, reading-memory.ts: timeline.reading.test.tsx for a chat switch, app/reload.test.tsx
// for Cmd+R.) The same long chat of uniquely marked rows as older-page-anchor.test.tsx, pages loaded on demand, on a
// manual clock; a restart is the app opened again over the storage the first one left.
//   nsh test src/features/session/dev/reading-restore.test.tsx
import { type App, expect, open, test } from "nsh/test";
import { fixtureIds } from "../../../core/fixtures";
import { warmUp } from "../../../testing/warm-up";
import { OLDER_PAGES_KEY, ROUTE_KEY, SIDEBAR_KEY, SYNC_KEY } from "./Entry";
import { newestEnd as endOf } from "./older-page-fixture";

const ENTRY = "./Entry.tsx";
const LIST = "id:agent-stream-list";
const COMPOSER = "id:session-composer";
const SPINNER = "id:load-older-history-spinner";
const OVERLAY = "id:reading-restoration-overlay";
const TURNS = 80;
const newestEnd = (app: App) => endOf(app, TURNS);
/** Where 0.1.0 to 0.1.13 stored the places. */
const OLD_KEY = "@hoorse:timeline/reading-positions";
const storage = (extra: Record<string, string> = {}) => ({ [ROUTE_KEY]: fixtureIds.longTimeline, [OLDER_PAGES_KEY]: String(TURNS), [SYNC_KEY]: "160", ...extra });
const DESKTOP = { platform: "macos" as const, width: 1280, height: 900, clock: {}, storage: storage({ [SIDEBAR_KEY]: "1" }) };
const PHONE = { platform: "web" as const, width: 390, height: 844, clock: {}, storage: storage() };
await warmUp(ENTRY, DESKTOP);
await warmUp(ENTRY, PHONE);

/** Frames on the manual clock until `done` holds. */
async function until(app: App, done: () => boolean, what: string, frames = 600): Promise<void> {
  for (let frame = 0; frame < frames; frame++) {
    if (done()) return;
    await app.clock!.runFor(16);
  }
  throw new Error("never: " + what);
}

async function openApp(options: typeof DESKTOP | typeof PHONE): Promise<App> {
  const app = await open(ENTRY, options);
  await app.waitFor(COMPOSER, { timeout: 20_000 });
  await app.waitFor(LIST, { timeout: 20_000 });
  await until(app, () => app.count("id:stream-row") > 0 && app.count(OVERLAY) === 0, "the chat opened");
  await app.clock!.runFor(16 * 60);
  return app;
}

/** Scrolls up through `pages` older pages, then on by two notches into the page: the reader stops in the middle of a row. */
async function readUpTo(app: App, pages: number): Promise<void> {
  for (let page = 0; page < pages; page++) {
    let notches = 0;
    while (app.count(SPINNER) === 0 && notches < 600) {
      await app.wheel(LIST, { y: -120 });
      await app.clock!.runFor(16);
      notches++;
    }
    expect(notches).toBeLessThan(600);
    await until(app, () => app.count(SPINNER) === 0, "the page landing");
    await app.clock!.runFor(16 * 30);
  }
  for (const delta of [-170, -95]) {
    await app.wheel(LIST, { y: delta });
    await app.clock!.runFor(16 * 12);
  }
}

for (const [name, options] of [["desktop 1280x900", DESKTOP], ["web phone 390x844", PHONE]] as const)
  test(`${name}: a chat left scrolled up three pages opens at its bottom after a restart, and nothing of its place is stored`, async () => {
    const app = await openApp(options);
    const end = newestEnd(app)!;
    await readUpTo(app, 3);
    // Long enough at rest for a place to be sampled, and for anything that would be written.
    await app.clock!.runFor(3000);
    expect(newestEnd(app)).toBeUndefined();
    const kept = app.storage();
    app.dispose();
    expect(Object.keys(kept).filter((key) => key.includes("reading"))).toEqual([]);
    using again = await openApp({ ...options, storage: kept } as typeof options);
    expect(Math.abs(newestEnd(again)! - end)).toBeLessThanOrEqual(1.5);
  }, 240_000);

test("the places an older version stored are deleted", async () => {
  using app = await openApp({ ...PHONE, storage: storage({ [OLD_KEY]: JSON.stringify([["local\n" + fixtureIds.longTimeline, { row: "msg_1", message: "msg_1", offset: 40 }]]) }) });
  expect(app.storage()[OLD_KEY]).toBeUndefined();
}, 240_000);
