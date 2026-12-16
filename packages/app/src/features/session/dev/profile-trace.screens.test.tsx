// Profiling harness (never part of the headless sweep: *.screens.test.*). Prints PROFILE lines; asserts nothing.
// See ~/.local/state/hoorse/instant/PROFILE.md for how to run it (headless counters, native `scripts/native-profile.sh`, Android through scripts/device-test.sh).
// Which views does one streamed chunk touch? Run with: nsh test --trace <this file> (prints every mount batch and commit time).
import { open, test } from "nsh/test";
import { fixtureIds } from "../../../core/fixtures";

test("trace: eight chunks of a streamed reply", async () => {
  const app = await open("./Entry.tsx", {
    platform: "macos", width: 1280, height: 900,
    storage: { "@hoorse:dev/session-route": fixtureIds.longTimeline, "@hoorse:dev/session-fixture": "{}" },
  });
  await app.waitFor("id:session-composer", { timeout: 20_000 });
  await app.wait(1500);
  console.log("TRACE-START");
  await app.host.send("dev.session-stream", { sessionID: fixtureIds.longTimeline, turns: 1, reply: "Streaming a short reply into the chat, one chunk at a time, to see what each one touches." });
  await app.waitUntil(() => app.storage()["@hoorse:dev/session-streamed"] !== undefined, { timeout: 30_000 });
  console.log("TRACE-END");
  app.dispose();
}, 60_000);
