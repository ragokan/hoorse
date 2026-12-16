// The reading anchor across older-history prepends on a real platform (the chat of older-page-anchor.test.tsx): the
// platform scrolls, lays out and applies NSH's scroll commands on its own frames, so a page that lands mid-gesture meets
// the real races a headless manual clock cannot have. Real gestures (macOS: trackpad events a frame apart; Android: a touch
// swipe) go toward older history; after each, the row being read has moved by the gesture at most (less where the loaded
// start clamps it), never more: nothing but the scroll moves it. Flings are gestures back to back with shrinking distances.
//   nsh test --target macos src/features/session/dev/older-page-anchor.device.test.tsx
//   scripts/device-test.sh android src/features/session/dev/older-page-anchor.device.test.tsx
import { type App, expect, open, test } from "nsh/test";
import { fixtureIds } from "../../../core/fixtures";
import { OLDER_PAGES_KEY, ROUTE_KEY, SIDEBAR_KEY, SYNC_KEY } from "./Entry";

const ENTRY = "./Entry.tsx";
const LIST = "id:agent-stream-list";
const COMPOSER = "id:session-composer";
const MARKER = /PG-(\d{4})-[A-Z0-9]+/;
const HOLE = 8;
const storage = (extra: Record<string, string> = {}) => ({ [ROUTE_KEY]: fixtureIds.longTimeline, [OLDER_PAGES_KEY]: "80", [SYNC_KEY]: "160", ...extra });
const round = (value: number) => Math.round(value * 100) / 100;

interface MarkerRow {
  marker: string;
  turn: number;
  y: number;
  height: number;
}

function sample(app: App) {
  const list = app.layout(LIST);
  const top = list?.y ?? 0;
  const listHeight = list?.height ?? 0;
  const all: { y: number; height: number; marker: string | null }[] = [];
  for (let i = 0; i < app.count("id:stream-row"); i++) {
    const box = app.layout("id:stream-row >> nth=" + i);
    if (!box || box.hidden) continue;
    const match = (app.accessibility("id:stream-row >> nth=" + i)?.name ?? "").match(MARKER);
    all.push({ y: box.y - top, height: box.height, marker: match ? match[0] : null });
  }
  all.sort((a, b) => a.y - b.y);
  let hole = 0;
  for (let i = 1; i < all.length; i++) hole = Math.max(hole, Math.min(all[i]!.y, listHeight) - Math.max(all[i - 1]!.y + all[i - 1]!.height, 0));
  const rows: MarkerRow[] = all.filter((row) => row.marker !== null).map((row) => ({ marker: row.marker!, turn: Number(row.marker!.slice(3, 7)), y: row.y, height: row.height }));
  return { rows, hole, listHeight };
}

/** The anchor's row in a later sample: a marker can sit in two rows, so its height tells them apart. */
const find = (rows: MarkerRow[], anchor: MarkerRow) => rows.find((row) => row.marker === anchor.marker && Math.abs(row.height - anchor.height) <= 1);
const oldestTurn = (rows: MarkerRow[]) => (rows.length ? Math.min(...rows.map((row) => row.turn)) : Number.NaN);
/** The row being read: the first one that starts in the top of the viewport. */
function reading(rows: MarkerRow[], listHeight: number): MarkerRow {
  const visible = rows.filter((row) => row.y + row.height > 0 && row.y < listHeight);
  const anchor = visible.find((row) => row.y >= 0 && row.y <= 250) ?? visible.find((row) => row.y >= 0) ?? visible[0];
  expect(anchor).toBeDefined();
  return anchor!;
}

/** The desktop window the headless tests use where the platform lets the test size it; else the platform's own. */
async function launch(): Promise<App> {
  let app: App;
  try {
    app = await open(ENTRY, { platform: "macos", width: 1280, height: 900, storage: storage({ [SIDEBAR_KEY]: "1" }) });
  } catch (error) {
    console.log("LAUNCH the platform's own size: " + String(error).slice(0, 160));
    app = await open(ENTRY, { storage: storage() });
  }
  await app.waitFor(COMPOSER, { timeout: 30_000 });
  await app.waitFor(LIST, { timeout: 30_000 });
  await app.wait(600);
  return app;
}

/** Gestures of \`sizes\` toward older history, each followed by \`pause\` ms; ends once \`pages\` older pages are in or the sizes run out. */
async function gestures(scenario: string, sizes: () => number[], rounds: number, pause: number, pages: number) {
  const app = await launch();
  const violations: string[] = [];
  let state = sample(app);
  const loadedAtStart = oldestTurn(state.rows);
  let oldest = loadedAtStart;
  let step = 0;
  for (let round_ = 0; round_ < rounds && violations.length === 0 && !(oldest <= loadedAtStart - pages * 5 + 1); round_++) {
    for (const delta of sizes()) {
      if (state.rows.length === 0 || violations.length > 0) break;
      const anchor = reading(state.rows, state.listHeight);
      try {
        await app.scroll(LIST, -delta);
      } catch {
        // at the top of what is loaded: the next page is on its way
      }
      if (pause > 0) await app.wait(pause);
      const after = sample(app);
      const now = find(after.rows, anchor);
      const moved = now ? now.y - anchor.y : Number.NaN;
      oldest = Math.min(oldest, oldestTurn(after.rows));
      console.log("ANCHOR " + JSON.stringify({ scenario, step, delta, anchor: anchor.marker, baseY: round(anchor.y), y: now ? round(now.y) : null, moved: round(moved), hole: round(after.hole), oldest: oldestTurn(after.rows), rows: after.rows.length }));
      if (!(moved >= -1.5 && moved <= delta + 1.5)) violations.push("step " + step + ": " + anchor.marker + (now ? " moved " + round(moved) + " pt" : " left the mounted rows") + " for a " + delta + " pt gesture");
      if (after.hole > HOLE) violations.push("step " + step + ": a " + round(after.hole) + " pt hole between rows");
      state = after;
      step++;
    }
  }
  console.log("ANCHOR " + JSON.stringify({ scenario: scenario + "-summary", loadedAtStart, oldest, steps: step }));
  if (!(oldest <= loadedAtStart - pages * 5 + 1)) violations.push("fewer than " + pages + " older pages were loaded (oldest mounted turn " + loadedAtStart + " -> " + oldest + ")");
  expect(violations).toEqual([]);
  app.dispose();
}

/** A fling's gestures: the first is long and each keeps part of the one before. */
const fling = (first: number, keep: number) => {
  const out: number[] = [];
  for (let size = first; size >= 60; size *= keep) out.push(Math.round(size));
  return out;
};

test("slow gestures toward older history through three landing pages: the reading row moves by no more than each gesture", async () => {
  await gestures("native-slow", () => Array.from({ length: 30 }, () => 150), 8, 30, 3);
}, 240_000);

test("flings of back to back gestures run through the pages that land on their way: the reading row moves by no more than each gesture", async () => {
  await gestures("native-fling", () => fling(420, 0.9), 8, 0, 3);
}, 240_000);
