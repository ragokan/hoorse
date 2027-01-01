// P5 flicker sweep, the session screen: startup, and an older page loading on scroll.
// Frame by frame on a manual clock (flicker-sweep-kit.ts, src/testing/frame-sweep.ts).
//   nsh test src/features/session/dev/flicker-sweep.startup.test.tsx
import { expect, open, test } from "nsh/test";
import { fixtureIds } from "../../../core/fixtures";
import { findFlickers, recorder, type SweepProbe } from "../../../testing/frame-sweep";
import { warmUp } from "../../../testing/warm-up";
import { OLDER_PAGES_KEY } from "./Entry";
import { olderPageMarker } from "./older-page-fixture";
import { ENTRY, MAC, storage, probeOf, report } from "./flicker-sweep-kit";

await warmUp(ENTRY, MAC);

const OLDER_TURNS = 80;

test("startup: the long chat with the sidebar opens without a blank, a gap or a jump", async () => {
  const app = await open(ENTRY, { ...MAC, clock: {}, storage: storage(fixtureIds.longTimeline) });
  const probe = probeOf(app);
  const rec = recorder(app, probe);
  rec.mark();
  rec.phase("startup", false);
  await rec.run(90);
  rec.phase("started settled", true);
  await rec.run(20);
  const flickers = findFlickers(rec.frames, probe, rec.phases);
  report("startup long chat", rec.frames, flickers);
  expect(flickers).toEqual([]);
  app.dispose();
}, 180_000);

test("startup: a session that needs permission shows its card without moving the composer or the header", async () => {
  const app = await open(ENTRY, { ...MAC, clock: {}, storage: storage(fixtureIds.needsPermission) });
  const probe: SweepProbe = { ...probeOf(app), anchors: { header: "id:session-header", composer: "id:session-composer", card: "id:permission-request-card" } };
  const rec = recorder(app, probe);
  rec.mark();
  rec.phase("startup", false);
  await rec.run(90);
  rec.phase("started settled", true);
  await rec.run(20);
  const flickers = findFlickers(rec.frames, probe, rec.phases);
  report("startup permission card", rec.frames, flickers);
  expect(flickers).toEqual([]);
  app.dispose();
}, 180_000);

// The chat is the unique-marker one (older-page-fixture.ts): the inflated one (BIG_KEY) repeats the base messages' text in
// every clone, so a clone entering the overscan as the real tail leaves it showed the tail's text coming back (a text-gap
// that no row went blank for). Here a text is on one row only, so a text that returns is a row that blanked and came back.
test("transcript: scrolling up to an older page loads it; what is on screen does not blank, bounce or move the composer", async () => {
  const app = await open(ENTRY, { ...MAC, clock: {}, storage: { ...storage(fixtureIds.longTimeline), [OLDER_PAGES_KEY]: String(OLDER_TURNS) } });
  await app.waitFor("id:session-composer", { timeout: 20_000 });
  await app.waitFor("id:agent-stream-list", { timeout: 20_000 });
  await app.wait(400);
  const probe: SweepProbe = {
    anchors: { header: "id:session-header", composer: "id:session-composer" },
    texts: [olderPageMarker(OLDER_TURNS - 1, "U") + " Check the retry paths."],
  };
  const rec = recorder(app, probe);
  rec.mark();
  rec.phase("settle", true);
  await rec.run(5);
  rec.phase("scroll up to the older page", false);
  for (let i = 0; i < 30; i++) {
    try {
      await app.scroll("id:agent-stream-list", -700);
    } catch {
      // at the top of what is loaded: the next older page is on its way
    }
    await rec.run(3);
  }
  rec.phase("older page settled", true);
  await rec.run(30);
  const flickers = findFlickers(rec.frames, probe, rec.phases);
  report("transcript older page on scroll", rec.frames, flickers);
  expect(flickers).toEqual([]);
  app.dispose();
}, 240_000);
