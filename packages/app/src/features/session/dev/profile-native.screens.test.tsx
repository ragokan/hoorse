// Native baseline scenarios with start/end markers (measurement only; not committed). See native-baseline.sh.
import { open, test, type App } from "nsh/test";
import { fixtureIds } from "../../../core/fixtures";

const ROUTE_KEY = "@hoorse:dev/session-route";
const FIXTURE_KEY = "@hoorse:dev/session-fixture";
const BIG_KEY = "@hoorse:dev/session-big";

async function openSession(big: number) {
  const app = await open("./Entry.tsx", { platform: "macos", width: 1280, height: 900, storage: { [ROUTE_KEY]: fixtureIds.longTimeline, [FIXTURE_KEY]: "{}", [BIG_KEY]: String(big) } });
  await app.waitFor("id:session-composer", { timeout: 20_000 });
  await app.wait(1500);
  return app;
}

test("native scroll, history 2000", async () => {
  const app = await openSession(2000);
  const sel = "id:agent-stream-list";
  console.log("NATIVE-SCROLL-START");
  for (let i = 0; i < 8; i++) {
    try { await app.scroll(sel, -700); } catch { await app.wait(400); }
    await app.wait(250);
  }
  console.log("NATIVE-SCROLL-END");
  app.dispose();
}, 120_000);

test("native idle visible, 60 s", async () => {
  const app = await openSession(200);
  console.log("NATIVE-IDLE-START");
  await app.wait(60_000);
  console.log("NATIVE-IDLE-END");
  app.dispose();
}, 150_000);

test("native idle hidden, 60 s", async () => {
  const app = await openSession(200);
  app.setLifecycle("background");
  await app.wait(1000);
  console.log("NATIVE-HIDDEN-START");
  await app.wait(60_000);
  console.log("NATIVE-HIDDEN-END");
  app.dispose();
}, 150_000);
