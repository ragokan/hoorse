// A chat's reading place across a relaunch on a real platform (the chat of reading-restore.test.tsx): the platform
// scrolls and lays out on its own frames, so the place the list measures is the one the reader left, and the restore
// meets the real timing of a page landing. A chat left scrolled up three pages reopens on the same rows at the same place;
// one left at its end reopens at its end.
//   nsh test --target macos src/features/session/dev/reading-restore.device.test.tsx
import { type App, expect, open, test } from "nsh/test";
import { fixtureIds } from "../../../core/fixtures";
import { OLDER_PAGES_KEY, ROUTE_KEY, SIDEBAR_KEY, SYNC_KEY } from "./Entry";

const ENTRY = "./Entry.tsx";
const LIST = "id:agent-stream-list";
const COMPOSER = "id:session-composer";
const OVERLAY = "id:reading-restoration-overlay";
const MARKER = /PG-(\d{4})-[A-Z0-9]+/;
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
  const rows: MarkerRow[] = [];
  for (let i = 0; i < app.count("id:stream-row"); i++) {
    const box = app.layout("id:stream-row >> nth=" + i);
    if (!box || box.hidden) continue;
    const match = (app.accessibility("id:stream-row >> nth=" + i)?.name ?? "").match(MARKER);
    if (match) rows.push({ marker: match[0], turn: Number(match[0].slice(3, 7)), y: box.y - top, height: box.height });
  }
  rows.sort((a, b) => a.y - b.y);
  return { rows, listHeight: list?.height ?? 0 };
}
const shown = (s: ReturnType<typeof sample>) => s.rows.filter((row) => row.y + row.height > 0 && row.y < s.listHeight);

async function launch(extra: Record<string, string> = {}): Promise<App> {
  const options = { platform: "macos" as const, width: 1280, height: 900, storage: storage({ [SIDEBAR_KEY]: "1", ...extra }) };
  let app: App;
  try {
    app = await open(ENTRY, options);
  } catch (error) {
    console.log("LAUNCH the platform's own size: " + String(error).slice(0, 160));
    app = await open(ENTRY, { storage: storage(extra) });
  }
  await app.waitFor(COMPOSER, { timeout: 30_000 });
  await app.waitFor(LIST, { timeout: 30_000 });
  await app.waitUntil(() => app.count("id:stream-row") > 0 && app.count(OVERLAY) === 0, { timeout: 30_000 });
  await app.wait(800);
  return app;
}

/** Scrolls toward older history until three older pages are in, then stops mid-row. */
async function readUp(app: App): Promise<void> {
  const start = Math.min(...sample(app).rows.map((row) => row.turn));
  for (let step = 0; step < 400; step++) {
    if (Math.min(...sample(app).rows.map((row) => row.turn)) <= start - 15) break;
    try {
      await app.scroll(LIST, -150);
    } catch {
      // the top of what is loaded: the next page is on its way
    }
    await app.wait(40);
  }
  await app.wait(1200);
  await app.scroll(LIST, -95);
  await app.wait(1500);
}

/** The app opened again over what the first one left in Storage. */
async function relaunch(app: App): Promise<App> {
  const kept = app.storage();
  console.log("RESTORE " + JSON.stringify({ stored: kept["@hoorse:timeline/reading-positions"] ?? null }));
  app.dispose();
  return await launch(kept);
}

test("macOS: a chat left scrolled up three pages reopens on the same rows at the same place", async () => {
  const app = await launch();
  await readUp(app);
  const before = sample(app);
  const again = await relaunch(app);
  const after = sample(again);
  let matched = 0;
  const violations: string[] = [];
  for (const row of shown(before)) {
    const now = after.rows.find((r) => r.marker === row.marker && Math.abs(r.height - row.height) <= 1);
    if (!now) continue;
    matched++;
    console.log("RESTORE " + JSON.stringify({ scenario: "native-up", marker: row.marker, before: round(row.y), after: round(now.y), dy: round(now.y - row.y) }));
    if (!(Math.abs(now.y - row.y) <= 2)) violations.push(row.marker + " moved " + round(now.y - row.y) + " pt");
  }
  if (matched < 2) violations.push("only " + matched + " of the rows on screen before are on screen after");
  expect(violations).toEqual([]);
  again.dispose();
}, 240_000);

test("macOS: a chat left at its end reopens at its end, with no drift", async () => {
  const app = await launch();
  await readUp(app);
  await app.press("id:scroll-to-bottom-button");
  await app.wait(2500);
  const before = sample(app);
  const last = before.rows.at(-1)!;
  const again = await relaunch(app);
  const after = sample(again);
  const now = after.rows.find((row) => row.marker === last.marker && Math.abs(row.height - last.height) <= 1);
  console.log("RESTORE " + JSON.stringify({ scenario: "native-bottom", marker: last.marker, before: round(last.y + last.height - before.listHeight), after: now && round(now.y + now.height - after.listHeight) }));
  expect(now).toBeDefined();
  expect(Math.abs(now!.y + now!.height - after.listHeight - (last.y + last.height - before.listHeight))).toBeLessThanOrEqual(2);
  again.dispose();
}, 240_000);

// The refresh (app/testing/reload-app.tsx: App.tsx's wiring over fixture Cores, reloaded by its button through the
// reloadApp that Cmd+R calls; a phone has no Cmd+R): module state survives it, the reading place is sampled by the
// reload's flush, and the chat remounts over a fresh Core.
const RELOAD_ENTRY = "../../../app/testing/reload-app.tsx";
const TIMELINE_ROUTE = JSON.stringify({ kind: "session", hostId: "local", sessionId: "ses_fx_timeline" });
// The harness's probe shows how many Cores it has made and the reload generation.
const state = (app: App) => app.texts().find((text) => text.startsWith("cores:")) ?? "";

/** The rows on screen with their place against the list's top, by their text. */
function namedRows(app: App) {
  const list = app.layout(LIST);
  const rows: { name: string; y: number; bottom: number }[] = [];
  for (let i = 0; i < app.count("id:stream-row"); i++) {
    const box = app.layout("id:stream-row >> nth=" + i);
    const name = (app.accessibility("id:stream-row >> nth=" + i)?.name ?? "").replace(/\s+/g, " ").slice(0, 48);
    if (!box || box.hidden || !list || !name || box.y + box.height <= list.y || box.y >= list.y + list.height) continue;
    rows.push({ name, y: Math.round(box.y - list.y), bottom: Math.round(box.y + box.height - list.y) });
  }
  return rows.sort((a, b) => a.y - b.y);
}

async function launchReload(): Promise<App> {
  const storage = { "@hoorse:app/last-route": TIMELINE_ROUTE };
  let app: App;
  try {
    app = await open(RELOAD_ENTRY, { platform: "macos", width: 1200, height: 800, storage });
  } catch (error) {
    console.log("LAUNCH the platform's own size: " + String(error).slice(0, 160));
    app = await open(RELOAD_ENTRY, { storage });
  }
  await app.waitFor("id:stream-row", { timeout: 30_000 });
  await app.wait(1500);
  return app;
}

async function refresh(app: App): Promise<void> {
  await app.press("id:reload-now");
  await app.waitUntil(() => state(app).includes("cores:2") && state(app).includes("gen:1"), { timeout: 30_000 });
  await app.waitFor("id:stream-row", { timeout: 30_000 });
  await app.waitUntil(() => app.count(OVERLAY) === 0, { timeout: 30_000 });
  await app.wait(1500);
}

test("a refresh of a chat scrolled up reopens on the same rows, and one at its end reopens at its end", async () => {
  const up = await launchReload();
  const atEnd = namedRows(up).at(-1)?.name;
  for (let i = 0; i < 4; i++) {
    try {
      await up.scroll(LIST, -300);
    } catch {
      // the top
    }
    await up.wait(100);
  }
  await up.wait(500);
  const before = namedRows(up);
  console.log("RESTORE " + JSON.stringify({ scenario: "refresh-up", before }));
  expect(before.length).toBeGreaterThan(1);
  expect(before.at(-1)?.name).not.toBe(atEnd);
  await refresh(up);
  const after = namedRows(up);
  console.log("RESTORE " + JSON.stringify({ scenario: "refresh-up", after, stored: up.storage()["@hoorse:timeline/reading-positions"] ?? null }));
  const violations: string[] = [];
  for (const row of before) {
    const now = after.find((r) => r.name === row.name);
    if (!now) violations.push(row.name + " is not on screen after the refresh");
    else if (Math.abs(now.y - row.y) > 2) violations.push(row.name + " moved " + (now.y - row.y) + " pt");
  }
  expect(violations).toEqual([]);
  up.dispose();

  const end = await launchReload();
  const last = namedRows(end).at(-1)!;
  await refresh(end);
  const again = namedRows(end).at(-1)!;
  console.log("RESTORE " + JSON.stringify({ scenario: "refresh-bottom", before: last, after: again }));
  expect(again.name).toBe(last.name);
  expect(Math.abs(again.bottom - last.bottom)).toBeLessThanOrEqual(2);
  end.dispose();
}, 240_000);
