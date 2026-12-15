// Profiling harness (never part of the headless sweep: *.screens.test.*). Prints PROFILE lines; asserts nothing.
// See ~/.local/state/hoorse/instant/PROFILE.md for how to run it (headless counters, native `scripts/native-profile.sh`, Android through scripts/device-test.sh).
// Native memory soak (30 minutes of use; run only through scripts/native-profile.sh, never in a sweep).
import { open, test } from "nsh/test";
import { fixtureIds } from "../../../core/fixtures";

const ROUTE_KEY = "@hoorse:dev/session-route";
const FIXTURE_KEY = "@hoorse:dev/session-fixture";
const BIG_KEY = "@hoorse:dev/session-big";
const MINUTES = 30;
const REPLY = Array.from({ length: 12 }, (_, i) => "Paragraph " + (i + 1) + ": the dispatcher applies full jitter to each retry, so deliveries that failed together no longer wake at the same instant.\n\n").join("");

async function openSession(big: number) {
  const app = await open("./Entry.tsx", { platform: "macos", width: 1280, height: 900, storage: { [ROUTE_KEY]: fixtureIds.longTimeline, [FIXTURE_KEY]: "{}", [BIG_KEY]: String(big) } });
  await app.waitFor("id:session-composer", { timeout: 20_000 });
  await app.wait(1500);
  return app;
}

test("soak: stream turns for 30 minutes", async () => {
  const app = await openSession(200);
  // One event streams turns one after the other (each a prompt and a reply) for the whole run, as an agent working would.
  await app.host.send("dev.session-stream", { sessionID: fixtureIds.longTimeline, turns: 100_000, reply: REPLY });
  const startedAt = Date.now();
  for (let minute = 1; minute <= MINUTES; minute++) {
    await app.wait(60_000);
    const c = app.workCounts();
    console.log("PROFILE-SOAK minute=" + minute + " elapsedS=" + Math.round((Date.now() - startedAt) / 1000) + " commits=" + c.commits + " mountItems=" + c.mountItems);
  }
  console.log("PROFILE-SOAK-END");
  app.dispose();
}, 2_400_000);
