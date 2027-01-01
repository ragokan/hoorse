// The reading anchor of older-page-anchor.test.tsx on the chat with runs of thinking and calls (and task lists).
//   nsh test src/features/session/dev/older-page-anchor.runs.test.tsx
import { test } from "nsh/test";
import { DESKTOP_RUNS, DESKTOP_TODOS, inFlight, PHONE_RUNS, slowScroll, stream, warmUpBoth } from "./older-page-scroll";

await warmUpBoth();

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
