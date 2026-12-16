// A chat's reading place across a refresh: the row at the viewport's top and how far the viewport sits past its
// start are kept per session (reading-memory.ts) and read back when the app starts again, so a chat left scrolled up
// reopens on the same row at the same place, and one left at the bottom reopens at the bottom. The same long chat of
// uniquely marked rows as older-page-anchor.test.tsx, pages loaded on demand, on a manual clock; a refresh is the app
// opened again over the storage the first one left.
//   nsh test src/features/session/dev/reading-restore.test.tsx
// Each check prints a RESTORE line (the write-up reads these).
import { type App, expect, open, test } from "nsh/test";
import { fixtureIds } from "../../../core/fixtures";
import { warmUp } from "../../../testing/warm-up";
import { READING_POSITIONS_KEY, readingPositionKey } from "../../timeline/stream/reading-memory";
import { OLDER_PAGES_KEY, ROUTE_KEY, SIDEBAR_KEY, SYNC_KEY } from "./Entry";
import { olderPageMarker } from "./older-page-fixture";

const ENTRY = "./Entry.tsx";
const LIST = "id:agent-stream-list";
const COMPOSER = "id:session-composer";
const SPINNER = "id:load-older-history-spinner";
const OVERLAY = "id:reading-restoration-overlay";
const TURNS = 80;
const storage = (extra: Record<string, string> = {}) => ({ [ROUTE_KEY]: fixtureIds.longTimeline, [OLDER_PAGES_KEY]: String(TURNS), [SYNC_KEY]: "160", ...extra });
const DESKTOP = { platform: "macos" as const, width: 1280, height: 900, clock: {}, storage: storage({ [SIDEBAR_KEY]: "1" }) };
const PHONE = { platform: "web" as const, width: 390, height: 844, clock: {}, storage: storage() };
await warmUp(ENTRY, DESKTOP);
await warmUp(ENTRY, PHONE);

interface MarkerRow {
  marker: string;
  turn: number;
  y: number;
  height: number;
}
interface Sample {
  rows: MarkerRow[];
  listHeight: number;
}

/** The mounted stream rows with a PG-####-X marker, top first, relative to the list's top. */
function sample(app: App): Sample {
  const list = app.layout(LIST);
  const top = list?.y ?? 0;
  const rows: MarkerRow[] = [];
  for (let i = 0; i < app.count("id:stream-row"); i++) {
    const box = app.layout("id:stream-row >> nth=" + i);
    if (!box || box.hidden) continue;
    const match = (app.accessibility("id:stream-row >> nth=" + i)?.name ?? "").match(/PG-\d{4}-[A-Z0-9]+/);
    if (match) rows.push({ marker: match[0], turn: Number(match[0].slice(3, 7)), y: box.y - top, height: box.height });
  }
  rows.sort((a, b) => a.y - b.y);
  return { rows, listHeight: list?.height ?? 0 };
}
const round = (value: number) => Math.round(value * 100) / 100;
const shown = (s: Sample) => s.rows.filter((row) => row.y + row.height > 0 && row.y < s.listHeight);
const oldestTurn = (s: Sample) => Math.min(...s.rows.map((row) => row.turn));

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
  await app.wait(400);
  await until(app, () => app.count("id:stream-row") > 0, "the rows");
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
  await app.clock!.runFor(16 * 40);
}

/** The app opened again over what the first one left in Storage: the stored places are read back, the chat opens as on a launch. */
async function refresh(app: App, options: typeof DESKTOP | typeof PHONE): Promise<App> {
  // The place is sampled 250 ms after the last scroll and written 500 ms after that.
  await app.clock!.runFor(2000);
  const kept = app.storage();
  console.log("RESTORE " + JSON.stringify({ stored: kept[READING_POSITIONS_KEY] ?? null }));
  app.dispose();
  const again = await open(ENTRY, { ...options, storage: kept });
  await again.waitFor(COMPOSER, { timeout: 20_000 });
  await again.waitFor(LIST, { timeout: 20_000 });
  await until(again, () => again.count("id:stream-row") > 0 && again.count(OVERLAY) === 0, "the chat opened");
  await again.clock!.runFor(16 * 60);
  return again;
}

/** Every marker row on screen before that is on screen after, at the same place (within `bound` pt), and enough of them to mean it. */
function expectSamePlace(scenario: string, before: Sample, after: Sample, bound = 1.5) {
  const violations: string[] = [];
  let matched = 0;
  for (const row of shown(before)) {
    const now = after.rows.find((r) => r.marker === row.marker && Math.abs(r.height - row.height) <= 1);
    if (!now) continue;
    matched++;
    const dy = now.y - row.y;
    console.log("RESTORE " + JSON.stringify({ scenario, marker: row.marker, before: round(row.y), after: round(now.y), dy: round(dy) }));
    if (!(Math.abs(dy) <= bound)) violations.push(row.marker + " moved " + round(dy) + " pt");
  }
  if (matched < 2) violations.push("only " + matched + " of the rows on screen before are on screen after (they showed " + shown(before).map((r) => r.marker).join(", ") + "; now " + shown(after).map((r) => r.marker).join(", ") + ")");
  expect(violations).toEqual([]);
}

async function leftScrolledUp(scenario: string, options: typeof DESKTOP | typeof PHONE) {
  const app = await openApp(options);
  await readUpTo(app, 3);
  const before = sample(app);
  expect(oldestTurn(before)).toBeLessThan(TURNS - 20);
  const again = await refresh(app, options);
  const after = sample(again);
  console.log("RESTORE " + JSON.stringify({ scenario, newest: olderPageMarker(TURNS - 1, "A"), beforeOldest: oldestTurn(before), afterOldest: oldestTurn(after), shownBefore: shown(before).map((r) => r.marker), shownAfter: shown(after).map((r) => r.marker) }));
  expectSamePlace(scenario, before, after);
  again.dispose();
}

async function leftAtBottom(scenario: string, options: typeof DESKTOP | typeof PHONE) {
  const app = await openApp(options);
  await readUpTo(app, 2);
  // Back to the newest end, as the reader does: the button, then the transcript at rest.
  await app.press("id:scroll-to-bottom-button");
  await app.clock!.runFor(16 * 90);
  const newest = olderPageMarker(TURNS - 1, "A");
  const before = sample(app);
  const last = before.rows.find((row) => row.marker === newest);
  expect(last).toBeDefined();
  const again = await refresh(app, options);
  const after = sample(again);
  const now = after.rows.find((row) => row.marker === newest);
  console.log("RESTORE " + JSON.stringify({ scenario, newest, before: last && round(last.y + last.height - before.listHeight), after: now && round(now.y + now.height - after.listHeight) }));
  expect(now).toBeDefined();
  // No drift: the newest row ends where it ended, against the list's bottom edge.
  expect(Math.abs(now!.y + now!.height - after.listHeight - (last!.y + last!.height - before.listHeight))).toBeLessThanOrEqual(1.5);
  expect(again.storage()[READING_POSITIONS_KEY] ?? "[]").not.toContain(fixtureIds.longTimeline);
  again.dispose();
}

test("desktop 1280x900: a chat left scrolled up three pages reopens on the same rows at the same place", async () => {
  await leftScrolledUp("desktop-up", DESKTOP);
}, 240_000);

test("web phone 390x844: a chat left scrolled up three pages reopens on the same rows at the same place", async () => {
  await leftScrolledUp("phone-up", PHONE);
}, 240_000);

test("desktop 1280x900: a chat left at the bottom reopens at the bottom, with no drift and nothing kept", async () => {
  await leftAtBottom("desktop-bottom", DESKTOP);
}, 240_000);

test("web phone 390x844: a chat left at the bottom reopens at the bottom, with no drift and nothing kept", async () => {
  await leftAtBottom("phone-bottom", PHONE);
}, 240_000);

test("web phone 390x844: a kept place whose row is gone opens at the bottom, and the overlay releases", async () => {
  const gone = JSON.stringify([[readingPositionKey("local", fixtureIds.longTimeline), { row: "msg_gone:text:0", message: "msg_gone", offset: 40 }]]);
  const options = { ...PHONE, storage: storage({ [READING_POSITIONS_KEY]: gone }) };
  const opened = async (opts: typeof PHONE) => {
    const app = await open(ENTRY, opts);
    await app.waitFor(COMPOSER, { timeout: 20_000 });
    await app.waitFor(LIST, { timeout: 20_000 });
    await until(app, () => app.count("id:stream-row") > 0 && app.count(OVERLAY) === 0, "the chat opened", 900);
    await app.clock!.runFor(16 * 60);
    return app;
  };
  const newest = olderPageMarker(TURNS - 1, "A");
  const endOf = (s: Sample) => {
    const row = s.rows.find((r) => r.marker === newest);
    return row ? row.y + row.height - s.listHeight : Number.NaN;
  };
  // The same chat with nothing kept: where a chat opens at its end.
  const fresh = await opened(PHONE);
  const expected = endOf(sample(fresh));
  fresh.dispose();
  const app = await opened(options);
  const actual = endOf(sample(app));
  console.log("RESTORE " + JSON.stringify({ scenario: "phone-gone", expected: round(expected), actual: round(actual) }));
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(1.5);
  app.dispose();
}, 240_000);
