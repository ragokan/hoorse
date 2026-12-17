// What a streamed chunk costs in the long chat, whose live turn has tool call groups: a text chunk changes the
// streaming row and nothing else, so the work per commit stays a few views whatever the chat holds (group views, their
// icons and their running shimmer used to be rebuilt by every chunk: about 15 mount items and 23 layouts a commit).
// Counts come from app.workCounts() over a steady stretch of the stream (after its first burst of mounts).
//   nsh test src/features/session/dev/stream-cost.test.tsx
import { expect, open, test } from "nsh/test";
import { fixtureIds } from "../../../core/fixtures";

const REPLY = Array.from({ length: 10 }, (_, i) => "Paragraph " + (i + 1) + ": the dispatcher now applies full jitter to each retry, so deliveries that failed together no longer wake at the same instant. `backoff(attempt)` returns a random delay up to the cap.\n\n").join("");
const BIG_KEY = "@hoorse:dev/session-big";

for (const history of [0, 2000]) {
  test("a streamed chunk touches the streaming row only, history " + history, async () => {
    const storage: Record<string, string> = { "@hoorse:dev/session-route": fixtureIds.longTimeline, "@hoorse:dev/session-fixture": "{}" };
    if (history) storage[BIG_KEY] = String(history);
    const app = await open("./Entry.tsx", { clock: {}, platform: "macos", width: 1280, height: 900, storage });
    await app.waitFor("id:session-composer", { timeout: 20_000 });
    await app.wait(1500);
    await app.host.send("dev.session-stream", { sessionID: fixtureIds.longTimeline, turns: 1, reply: REPLY });
    // Past the first mounts (the prompt, the turn's rows), in the middle of the reply.
    await app.wait(1500);
    const streaming = app.storage()["@hoorse:dev/session-streamed"] === undefined;
    // Sample each single-commit step on its own: a wall-clock window's average is dominated by the reply's
    // paragraph boundaries (a new block re-lays out the streaming row: one commit of ~25 layouts) and by how many
    // deltas the machine's timer delivered, which says nothing about the per-chunk cost this test guards. A chunk
    // that rebuilt the tool rows would show on every commit, so the median and p75 step are the measure; the
    // paragraph bursts are one commit each and leave the p75 at zero layouts.
    const steps: { commits: number; mountItems: number; layouts: number }[] = [];
    let prev = app.workCounts();
    for (let tick = 0; tick < 500 && app.storage()["@hoorse:dev/session-streamed"] === undefined; tick++) {
      await app.wait(8);
      const now = app.workCounts();
      const commits = now.commits - prev.commits;
      if (commits > 0) steps.push({ commits, mountItems: (now.mountItems - prev.mountItems) / commits, layouts: (now.layouts - prev.layouts) / commits });
      prev = now;
    }
    const singles = steps.filter((step) => step.commits === 1);
    const median = (values: number[]) => {
      const sorted = [...values].sort((a, b) => a - b);
      return sorted[Math.floor(sorted.length / 2)] ?? 0;
    };
    const p75 = (values: number[]) => {
      const sorted = [...values].sort((a, b) => a - b);
      return sorted[Math.floor(sorted.length * 0.75)] ?? 0;
    };
    const mounts = singles.map((step) => step.mountItems);
    const layouts = singles.map((step) => step.layouts);
    console.log(
      "COST " +
        JSON.stringify({
          history,
          streaming,
          singles: singles.length,
          commits: steps.reduce((sum, step) => sum + step.commits, 0),
          perCommit: { medianMounts: median(mounts), p75Mounts: p75(mounts), medianLayouts: median(layouts), p75Layouts: p75(layouts) },
          burstSteps: steps.filter((step) => step.mountItems > 4).length,
        }),
    );
    expect(streaming).toBe(true);
    expect(singles.length).toBeGreaterThan(20);
    expect(median(mounts)).toBeLessThan(4);
    expect(p75(mounts)).toBeLessThan(4);
    expect(median(layouts)).toBeLessThan(3);
    expect(p75(layouts)).toBeLessThan(3);
    await app.waitUntil(() => app.storage()["@hoorse:dev/session-streamed"] !== undefined, { timeout: 30_000 });
    await app.wait(300);
    expect(app.texts().some((text) => text.includes("Paragraph 10:") && text.includes("up to the cap"))).toBe(true);
    app.dispose();
  }, 120_000);
}
