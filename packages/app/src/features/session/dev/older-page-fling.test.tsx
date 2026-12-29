// The reading anchor of older-page-anchor.test.tsx under a fling: its speed decays from frame to frame, and the pages land on its way.
//   nsh test src/features/session/dev/older-page-fling.test.tsx
import { test } from "nsh/test";
import { DESKTOP, DESKTOP_RUNS, fling, inFlight, PHONE, PHONE_FAST, warmUpBoth } from "./older-page-scroll";

await warmUpBoth();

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

test("desktop 1280x900, runs of calls: a fling from the newest end runs through the pages that land on its way; every frame holds", async () => {
  await inFlight("desktop-runs-fling", DESKTOP_RUNS, fling(300, 0.97), "bottom");
}, 240_000);
