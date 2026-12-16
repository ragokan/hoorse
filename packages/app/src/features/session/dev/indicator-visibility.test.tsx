// A running chat's indicators (the synced loader under the turn, the tool shimmer) loop only while the app is seen: they
// stop while it is in the background (minimized or hidden: lifecycle "background") and run again once it is seen.
// Headless: the manual clock moves the loops; the dev entry reports how many are looping (dev.indicator-report).
//   nsh test src/features/session/dev/indicator-visibility.test.tsx
import { expect, open, test } from "nsh/test";
import { fixtureIds } from "../../../core/fixtures";

const ENTRY = "./Entry.tsx";
const ROUTE_KEY = "@hoorse:dev/session-route";
const FIXTURE_KEY = "@hoorse:dev/session-fixture";
const LOOPS_KEY = "@hoorse:dev/indicator-loops";
const START = 1_800_000_000_000;

test("a running chat's indicators stop in the background and resume when the app is seen", async () => {
  const app = await open(ENTRY, {
    platform: "macos",
    width: 1280,
    height: 900,
    clock: { time: START },
    storage: { [ROUTE_KEY]: fixtureIds.working, [FIXTURE_KEY]: "{}" },
  });
  await app.waitFor("id:session-composer", { timeout: 20_000 });
  let seq = 0;
  const looping = async () => {
    seq += 1;
    await app.host.send("dev.indicator-report", { seq });
    await app.waitUntil(() => (app.storage()[LOOPS_KEY] ?? "").startsWith(seq + ":"));
    return Number(app.storage()[LOOPS_KEY]!.split(":")[1]);
  };
  await app.clock!.runFor(3_000);
  const seen = await looping();
  await app.setLifecycle("background");
  await app.clock!.runFor(1_000);
  const background = await looping();
  await app.setLifecycle("active");
  await app.clock!.runFor(1_000);
  const resumed = await looping();
  console.log("INDICATOR-VISIBILITY seen=" + seen + " background=" + background + " resumed=" + resumed);
  expect(seen).toBeGreaterThan(0);
  expect(background).toBe(0);
  expect(resumed).toBeGreaterThan(0);
  app.dispose();
}, 120_000);
