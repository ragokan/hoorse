// The reading anchor across older-history prepends (Beta 22 bug: scrolling up a long chat lost its place when an older
// page loaded, and the view jumped a page above). A long chat of uniquely marked, mixed-height rows (prompts, replies,
// code, tool groups, screenshots) pages in older history while the test scrolls toward it, frame by frame on a manual
// clock. The row being read must keep its screen position (within 1 pt) on every frame, a page landing during a fling
// must add no displacement to the wheel's own step, and the rows between must not leave a hole.
// The flings are in older-page-fling.test.tsx.
//   nsh test src/features/session/dev/older-page-anchor.test.tsx
// Each frame prints an ANCHOR line (the y-trace the write-up reads).
import { test } from "nsh/test";
import { backToTail, DESKTOP, DESKTOP_FAST, DESKTOP_RUNS, DESKTOP_TODOS, inFlight, PHONE, PHONE_RUNS, slowScroll, stream, warmUpBoth } from "./older-page-scroll";

await warmUpBoth();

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

test("desktop 1280x900, runs of calls: slow scroll, pages that end inside a run land with the reading row held within 1 pt on every frame", async () => {
  await slowScroll("desktop-runs-slow", DESKTOP_RUNS);
}, 240_000);

test("web phone 390x844, runs of calls: slow scroll, pages that end inside a run land with the reading row held within 1 pt on every frame", async () => {
  await slowScroll("phone-runs-slow", PHONE_RUNS);
}, 240_000);

test("desktop 1280x900, runs of calls: a page lands while a stream of wheel notches is in flight; the reading row moves by the step alone", async () => {
  await inFlight("desktop-runs-stream", DESKTOP_RUNS, stream(24, 22), "older");
}, 240_000);

// The first loaded task list is rebuilt from the older list: its rows are the changes since that list, so the rows the
// landing adds to the view (a run's row that grows, the task rows that replace "Created 4 tasks") push the rows below them down
// by their own height, 166 pt here. The page's height (over 1200 pt here) must not.
const REBUILT_ROWS = 250;
test("desktop 1280x900, runs of calls and task lists: slow scroll, pages whose first task list is rebuilt move the reading row by the rows they rebuild and no more", async () => {
  await slowScroll("desktop-todos-slow", DESKTOP_TODOS, REBUILT_ROWS);
}, 240_000);
