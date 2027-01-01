// The flings of older-page-fling.test.tsx on the web phone.
//   nsh test src/features/session/dev/older-page-fling.phone.test.tsx
import { test } from "nsh/test";
import { fling, inFlight, PHONE, PHONE_FAST, warmUpBoth } from "./older-page-scroll";

await warmUpBoth();

test("web phone 390x844: a fling from the newest end runs through the pages that land on its way; every frame holds", async () => {
  await inFlight("phone-fling", PHONE_FAST, fling(220, 0.97), "bottom");
}, 240_000);

test("web phone 390x844: a fling that reaches the loaded start while its page loads goes on into the page when it lands", async () => {
  await inFlight("phone-fling-edge", PHONE, fling(160, 0.95), "older");
}, 240_000);
