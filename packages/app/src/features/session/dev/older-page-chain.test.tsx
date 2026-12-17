// A page that lands must not ask for the next one by itself. The list keeps the reader's place across a prepend by
// moving its offset, and no scroll event reports that until the next frame; pagination used to read the offset from
// before the page ("at the start") and load another page, then another, until the whole history was in: 99 reads for a
// 2000-message chat from one scroll to the loaded start with a host that answers at once (the same on an Android
// emulator under real touch swipes, 0 ms: 99 reads; 120 ms: 3 or 4 a swipe sequence that needed 2), at a cost in
// data, memory (a 133,000 pt list) and jank per page. After the scroll to the loaded start, the reads that follow are
// the pages that scroll needs, not the history.
//   nsh test src/features/session/dev/older-page-chain.test.tsx
import { expect, open, test } from "nsh/test";
import { fixtureIds } from "../../../core/fixtures";
import { BIG_KEY, PAGE_READS_KEY, ROUTE_KEY, SYNC_KEY } from "./Entry";

const LIST = "id:agent-stream-list";
const COMPOSER = "id:session-composer";
const DESKTOP = { platform: "macos" as const, width: 1280, height: 900 };
const PHONE = { platform: "web" as const, width: 390, height: 844 };

for (const [name, size] of [["desktop 1280x900", DESKTOP], ["web phone 390x844", PHONE]] as const) {
  for (const delay of ["0", "8", "64"]) {
    test(name + ", reads answered after " + delay + " ms: a scroll to the loaded start of a 2000-message chat reads the page it needs, not the history", async () => {
      const app = await open("./Entry.tsx", { ...size, clock: {}, storage: { [ROUTE_KEY]: fixtureIds.longTimeline, [BIG_KEY]: "2000", [SYNC_KEY]: delay } });
      await app.waitFor(COMPOSER, { timeout: 20_000 });
      await app.waitFor(LIST, { timeout: 20_000 });
      await app.clock!.runFor(16 * 60);
      const reads = () => Number(app.storage()[PAGE_READS_KEY] ?? 0);
      const before = reads();
      // Scroll up until the first older page is asked for.
      let steps = 0;
      while (reads() === before && steps < 60) {
        try {
          await app.scroll(LIST, -700);
        } catch {
          // at the top of what is loaded
        }
        await app.clock!.runFor(16);
        steps++;
      }
      expect(reads()).toBeGreaterThan(before);
      // Let everything that is going to be read be read.
      await app.clock!.runFor(16 * 240);
      const read = reads() - before;
      console.log("CHAIN " + JSON.stringify({ name, delay, steps, reads: read }));
      // One page asked for at the start; one more if the scroll's own overshoot reached the start again.
      expect(read).toBeLessThanOrEqual(2);
      app.dispose();
    }, 120_000);
  }
}
