// The reading anchor across older-history prepends (Beta 22 bug: scrolling up a long chat lost its place when an older
// page loaded, and the view jumped a page above). A long chat of uniquely marked, mixed-height rows (prompts, replies,
// code, tool groups, screenshots) pages in older history while the test scrolls toward it, frame by frame on a manual
// clock. The row being read must keep its screen position (within 1 pt) on every frame, a page landing during a fling
// must add no displacement to the wheel's own step, and the rows between must not leave a hole.
//   nsh test src/features/session/dev/older-page-anchor.test.tsx
// Each frame prints an ANCHOR line (the y-trace the write-up reads).
import { type App, expect, open, test } from "nsh/test";
import { fixtureIds } from "../../../core/fixtures";
import { warmUp } from "../../../testing/warm-up";
import { OLDER_PAGES_KEY, ROUTE_KEY, SIDEBAR_KEY, SYNC_KEY } from "./Entry";
import { olderPageMarker } from "./older-page-fixture";

const ENTRY = "./Entry.tsx";
const LIST = "id:agent-stream-list";
const COMPOSER = "id:session-composer";
const SPINNER = "id:load-older-history-spinner";
const TURNS = 80;
const storage = (delay: string, extra: Record<string, string> = {}) => ({ [ROUTE_KEY]: fixtureIds.longTimeline, [OLDER_PAGES_KEY]: String(TURNS), [SYNC_KEY]: delay, ...extra });
const DESKTOP = { platform: "macos" as const, width: 1280, height: 900, clock: {}, storage: storage("160", { [SIDEBAR_KEY]: "1" }) };
const DESKTOP_FAST = { ...DESKTOP, storage: storage("64", { [SIDEBAR_KEY]: "1" }) };
const PHONE = { platform: "web" as const, width: 390, height: 844, clock: {}, storage: storage("160") };
const PHONE_FAST = { ...PHONE, storage: storage("64") };
// The same chat with runs of thinking and calls after each reply: a page that ends inside a run extends the run's group when it lands.
const RUNS = { [OLDER_PAGES_KEY]: TURNS + ":runs" };
const DESKTOP_RUNS = { ...DESKTOP, storage: storage("160", { [SIDEBAR_KEY]: "1", ...RUNS }) };
const PHONE_RUNS = { ...PHONE, storage: storage("160", RUNS) };
// And a task list write after each run: the first loaded one is rebuilt from the older list when its page lands.
const TODOS = { [OLDER_PAGES_KEY]: TURNS + ":todos" };
const DESKTOP_TODOS = { ...DESKTOP, storage: storage("160", { [SIDEBAR_KEY]: "1", ...TODOS }) };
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
  /** The most blank space between two neighbouring mounted rows that lies inside the viewport, in pt (a row not bound). */
  hole: number;
  listHeight: number;
}

/** The mounted stream rows with a PG-####-X marker, top first, relative to the list's top; and any hole between rows. */
function sample(app: App): Sample {
  const list = app.layout(LIST);
  const top = list?.y ?? 0;
  const all: { y: number; height: number; marker: string | null }[] = [];
  for (let i = 0; i < app.count("id:stream-row"); i++) {
    const box = app.layout("id:stream-row >> nth=" + i);
    if (!box || box.hidden) continue;
    const match = (app.accessibility("id:stream-row >> nth=" + i)?.name ?? "").match(/PG-\d{4}-[A-Z0-9]+/);
    all.push({ y: box.y - top, height: box.height, marker: match ? match[0] : null });
  }
  all.sort((a, b) => a.y - b.y);
  const listHeight = list?.height ?? 0;
  let hole = 0;
  for (let i = 1; i < all.length; i++) {
    const from = Math.max(all[i - 1]!.y + all[i - 1]!.height, 0);
    const to = Math.min(all[i]!.y, listHeight);
    hole = Math.max(hole, to - from);
  }
  const rows = all.filter((row) => row.marker !== null).map((row) => ({ marker: row.marker!, turn: Number(row.marker!.slice(3, 7)), y: row.y, height: row.height }));
  return { rows, hole, listHeight };
}

/** The anchor's row in a later sample: a marker can sit in two rows (a reply and its footer), so its height tells them apart. */
const find = (rows: MarkerRow[], anchor: MarkerRow) => rows.find((row) => row.marker === anchor.marker && Math.abs(row.height - anchor.height) <= 1);
const oldestTurn = (rows: MarkerRow[]) => Math.min(...rows.map((row) => row.turn));
/** Rows sit edge to edge (a few pt of spacing at most); a row that is not bound leaves 30 pt or more. */
const HOLE = 8;
const round = (value: number) => Math.round(value * 100) / 100;

async function openApp(options: typeof DESKTOP | typeof PHONE): Promise<App> {
  const app = await open(ENTRY, options);
  await app.waitFor(COMPOSER, { timeout: 20_000 });
  await app.waitFor(LIST, { timeout: 20_000 });
  await app.wait(400);
  return app;
}

/** One notch a frame toward older history until the list asks for a page (the spinner shows). */
async function wheelToOlderPage(app: App): Promise<void> {
  let notches = 0;
  while (app.count(SPINNER) === 0 && notches < 600) {
    await app.wheel(LIST, { y: -120 });
    await app.clock!.runFor(16);
    notches++;
  }
  expect(notches).toBeLessThan(600);
}

/** The row being read: the first one that starts inside the viewport. */
function reading(s: Sample, maxStart = Infinity): MarkerRow {
  const visible = s.rows.filter((row) => row.y + row.height > 0 && row.y < s.listHeight);
  const anchor = visible.find((row) => row.y >= 0 && row.y <= maxStart) ?? visible.find((row) => row.y >= 0) ?? visible[0];
  expect(anchor).toBeDefined();
  return anchor!;
}

function trace(scenario: string, page: number, frame: number, data: Record<string, unknown>) {
  console.log("ANCHOR " + JSON.stringify({ scenario, page, frame, ...data }));
}

/** Slow scrolling: older pages land one after another on a still list; the reading row never moves. */
async function slowScroll(scenario: string, options: typeof DESKTOP | typeof PHONE, bound = 1) {
  const app = await openApp(options);
  const violations: string[] = [];
  let measured = 0;
  for (let page = 0; page < 3; page++) {
    await wheelToOlderPage(app);
    const first = sample(app);
    const anchor = reading(first);
    const oldestBefore = oldestTurn(first.rows);
    const baseMeasures = app.workCounts().textMeasures;
    let landed = -1;
    let quiet = 0;
    for (let frame = 0; frame < 50; frame++) {
      await app.clock!.runFor(16);
      const s = sample(app);
      const now = find(s.rows, anchor);
      const dy = now ? now.y - anchor.y : Number.NaN;
      const spinner = app.count(SPINNER);
      if (landed < 0 && oldestTurn(s.rows) < oldestBefore) landed = frame;
      trace(scenario, page, frame, { anchor: anchor.marker, baseY: round(anchor.y), y: now ? round(now.y) : null, dy: round(dy), hole: round(s.hole), spinner, oldest: oldestTurn(s.rows), rows: s.rows.length, measures: app.workCounts().textMeasures });
      if (!(Math.abs(dy) <= bound)) violations.push("page " + page + " frame " + frame + ": " + anchor.marker + (now ? " moved " + round(dy) + " pt" : " left the mounted rows"));
      if (s.hole > HOLE) violations.push("page " + page + " frame " + frame + ": a " + round(s.hole) + " pt hole between rows");
      if (landed >= 0 && spinner === 0 && ++quiet >= 4) break;
    }
    measured += app.workCounts().textMeasures - baseMeasures;
    trace(scenario + "-summary", page, landed, { anchor: anchor.marker, oldestBefore, oldestAfter: oldestTurn(sample(app).rows) });
    if (landed < 0) violations.push("page " + page + " never landed");
  }
  // The prepended rows were estimated, then measured, while the anchor held.
  if (measured <= 0) violations.push("no prepended row was measured");
  expect(violations).toEqual([]);
  app.dispose();
}

/**
 * The wheel turns every frame by deltas that follow \`speeds\` (a stream of notches, or a fling's decaying run), so a page
 * lands while the scroll is in flight. After the wheel the reading row moved by the step (less where the loaded start
 * clamps it); after the frame that follows, by nothing: a landing adds no displacement of its own.
 */
async function inFlight(scenario: string, options: typeof DESKTOP | typeof PHONE, speeds: number[], from: "bottom" | "older", after = Infinity) {
  const app = await openApp(options);
  const violations: string[] = [];
  if (from === "older") await wheelToOlderPage(app);
  const start = sample(app);
  let anchor = reading(start, 250);
  let previousY = anchor.y;
  const oldestBefore = oldestTurn(start.rows);
  let landed = -1;
  let movedAfterLanding = 0;
  let clamped = 0;
  for (let step = 0; step < speeds.length; step++) {
    const delta = speeds[step]!;
    await app.wheel(LIST, { y: -delta });
    const afterWheel = sample(app);
    const wheeled = find(afterWheel.rows, anchor);
    await app.clock!.runFor(16);
    const afterFrame = sample(app);
    const framed = find(afterFrame.rows, anchor);
    const wheelDy = wheeled ? wheeled.y - previousY : Number.NaN;
    const frameDy = framed && wheeled ? framed.y - wheeled.y : Number.NaN;
    const oldestNow = oldestTurn(afterFrame.rows);
    if (landed < 0 && oldestNow < oldestBefore) landed = step;
    const clampedStep = wheelDy < delta - 1.5;
    if (clampedStep) clamped++;
    else if (landed >= 0) movedAfterLanding++;
    trace(scenario, 0, step, { anchor: anchor.marker, delta: round(delta), y: framed ? round(framed.y) : null, wheelDy: round(wheelDy), frameDy: round(frameDy), hole: round(Math.max(afterWheel.hole, afterFrame.hole)), spinner: app.count(SPINNER), oldest: oldestNow, rows: afterFrame.rows.length });
    if (!(wheelDy >= -1 && wheelDy <= delta + 1)) violations.push("step " + step + ": " + anchor.marker + (wheeled ? " moved " + round(wheelDy) + " pt for a " + round(delta) + " pt wheel" : " left the mounted rows"));
    if (!(Math.abs(frameDy) <= 1)) violations.push("step " + step + ": " + anchor.marker + (framed ? " moved " + round(frameDy) + " pt in the frame after the wheel" : " left the mounted rows"));
    if (Math.max(afterWheel.hole, afterFrame.hole) > HOLE) violations.push("step " + step + ": a hole between rows");
    // The next step reads the row the reader sees now: the scroll carries it away from the first one.
    if (landed >= 0 && step - landed >= after) break;
    if (framed) previousY = framed.y;
    if (framed && framed.y > afterFrame.listHeight - 40) {
      anchor = reading(afterFrame, 250);
      previousY = anchor.y;
    }
  }
  trace(scenario + "-summary", 0, landed, { oldestBefore, oldestAfter: oldestTurn(sample(app).rows), movedAfterLanding, clamped });
  if (landed < 0) violations.push("no page landed during the scroll");
  if (movedAfterLanding < 1) violations.push("the scroll did not go on after the page landed");
  expect(violations).toEqual([]);
  app.dispose();
}

/**
 * Three older pages landed (each a keyed splice at the list's start): the way back to the newest end shows the tail's
 * rows and leaves no hole on any frame. (A splice at the start once left the tail's cell blank; the guard that avoided
 * it was this bug's cause.)
 */
async function backToTail(scenario: string, options: typeof DESKTOP | typeof PHONE) {
  const app = await openApp(options);
  const violations: string[] = [];
  for (let page = 0; page < 3; page++) {
    await wheelToOlderPage(app);
    await app.clock!.runFor(16 * 30);
  }
  const tail = olderPageMarker(TURNS - 1, "A");
  let steps = 0;
  let still = 0;
  let tailY = Number.NaN;
  // Down to the end: the tail row stops moving under the wheel.
  while (still < 3 && steps < 400) {
    await app.wheel(LIST, { y: 240 });
    await app.clock!.runFor(16);
    const s = sample(app);
    if (s.hole > HOLE) violations.push("step " + steps + ": a " + round(s.hole) + " pt hole between rows");
    const y = s.rows.find((r) => r.marker === tail)?.y ?? Number.NaN;
    still = y === tailY ? still + 1 : 0;
    tailY = y;
    steps++;
  }
  await app.clock!.runFor(16 * 20);
  const end = sample(app);
  const row = end.rows.find((r) => r.marker === tail);
  trace(scenario, 0, steps, { tail, y: row ? round(row.y) : null, height: row ? round(row.height) : null, hole: round(end.hole), rows: end.rows.length });
  if (!row) violations.push("the tail row " + tail + " is not on screen after " + steps + " steps");
  else if (!(row.y < end.listHeight && row.y + row.height > 0)) violations.push("the tail row is out of the viewport");
  if (end.hole > HOLE) violations.push("a " + round(end.hole) + " pt hole between rows at the tail");
  expect(violations).toEqual([]);
  app.dispose();
}

const stream = (step: number, count: number) => Array.from({ length: count }, () => step);
/** A fling: the first notch is fast and each frame keeps \`keep\` of the speed (a UIKit-like decay). */
const fling = (first: number, keep: number) => {
  const out: number[] = [];
  for (let speed = first; speed >= 6; speed *= keep) out.push(speed);
  return out;
};

test("desktop 1280x900: slow scroll, three older pages land with the reading row held within 1 pt on every frame", async () => {
  await slowScroll("desktop-slow", DESKTOP);
}, 240_000);

test("web phone 390x844: slow scroll, three older pages land with the reading row held within 1 pt on every frame", async () => {
  await slowScroll("phone-slow", PHONE);
}, 240_000);

test("desktop 1280x900: after three older pages landed, scrolling back down shows the tail rows with no hole", async () => {
  await backToTail("desktop-tail", DESKTOP);
}, 240_000);

test("web phone 390x844: after three older pages landed, scrolling back down shows the tail rows with no hole", async () => {
  await backToTail("phone-tail", PHONE);
}, 240_000);

test("desktop 1280x900: a page lands while a stream of wheel notches is in flight; the reading row moves by the step alone", async () => {
  await inFlight("desktop-stream", DESKTOP, stream(24, 22), "older");
}, 240_000);

test("desktop 1280x900: the page lands on the first frame of a fast stream (slow link off); the row moves by the step alone", async () => {
  await inFlight("desktop-stream-fast", DESKTOP_FAST, stream(24, 16), "older");
}, 240_000);

test("web phone 390x844: a page lands while a stream of wheel notches is in flight; the reading row moves by the step alone", async () => {
  await inFlight("phone-stream", PHONE, stream(16, 20), "older");
}, 240_000);

test("desktop 1280x900: a fling from the newest end runs through the pages that land on its way; every frame holds", async () => {
  await inFlight("desktop-fling", DESKTOP, fling(300, 0.97), "bottom");
}, 240_000);

test("desktop 1280x900: a fling that reaches the loaded start while its page loads goes on into the page when it lands", async () => {
  // Checked up to 6 frames after the landing: nine frames after it, this fling mounts a tall row a few points above the
  // viewport and the headless wheel (an instant scroll, queued in the commit that measures that row) loses the measure's
  // anchoring (588 pt, NSH 0.9 and 0.10, gone when a frame passes between wheels): not the landing's; see the commit.
  await inFlight("desktop-fling-edge", DESKTOP, fling(200, 0.95), "older", 6);
}, 240_000);

test("web phone 390x844: a fling from the newest end runs through the pages that land on its way; every frame holds", async () => {
  await inFlight("phone-fling", PHONE_FAST, fling(220, 0.97), "bottom");
}, 240_000);

test("web phone 390x844: a fling that reaches the loaded start while its page loads goes on into the page when it lands", async () => {
  await inFlight("phone-fling-edge", PHONE, fling(160, 0.95), "older");
}, 240_000);

test("desktop 1280x900, runs of calls: slow scroll, pages that end inside a run land with the reading row held within 1 pt on every frame", async () => {
  await slowScroll("desktop-runs-slow", DESKTOP_RUNS);
}, 240_000);

test("web phone 390x844, runs of calls: slow scroll, pages that end inside a run land with the reading row held within 1 pt on every frame", async () => {
  await slowScroll("phone-runs-slow", PHONE_RUNS);
}, 240_000);

test("desktop 1280x900, runs of calls: a page lands while a stream of wheel notches is in flight; the reading row moves by the step alone", async () => {
  await inFlight("desktop-runs-stream", DESKTOP_RUNS, stream(24, 22), "older");
}, 240_000);

test("desktop 1280x900, runs of calls: a fling from the newest end runs through the pages that land on its way; every frame holds", async () => {
  await inFlight("desktop-runs-fling", DESKTOP_RUNS, fling(300, 0.97), "bottom");
}, 240_000);

// The first loaded task list is rebuilt from the older list: its rows are the changes since that list, so the rows the
// landing adds to the view (a run's row that grows, the task rows that replace "Created 4 tasks") push the rows below them down
// by their own height, 166 pt here. The page's height (over 1200 pt here) must not.
const REBUILT_ROWS = 250;
test("desktop 1280x900, runs of calls and task lists: slow scroll, pages whose first task list is rebuilt move the reading row by the rows they rebuild and no more", async () => {
  await slowScroll("desktop-todos-slow", DESKTOP_TODOS, REBUILT_ROWS);
}, 240_000);
