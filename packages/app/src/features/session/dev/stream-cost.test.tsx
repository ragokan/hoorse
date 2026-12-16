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
    const app = await open("./Entry.tsx", { platform: "macos", width: 1280, height: 900, storage });
    await app.waitFor("id:session-composer", { timeout: 20_000 });
    await app.wait(1500);
    await app.host.send("dev.session-stream", { sessionID: fixtureIds.longTimeline, turns: 1, reply: REPLY });
    // Past the first mounts (the prompt, the turn's rows), in the middle of the reply.
    await app.wait(1500);
    const before = app.workCounts();
    await app.wait(1000);
    const after = app.workCounts();
    const streaming = app.storage()["@hoorse:dev/session-streamed"] === undefined;
    const commits = after.commits - before.commits;
    const mountItems = after.mountItems - before.mountItems;
    const layouts = after.layouts - before.layouts;
    console.log("COST " + JSON.stringify({ history, streaming, commits, mountItems, layouts, ops: after.ops - before.ops, perCommit: { mountItems: +(mountItems / Math.max(commits, 1)).toFixed(2), layouts: +(layouts / Math.max(commits, 1)).toFixed(2) } }));
    expect(streaming).toBe(true);
    expect(commits).toBeGreaterThan(10);
    expect(mountItems / commits).toBeLessThan(4);
    expect(layouts / commits).toBeLessThan(3);
    await app.waitUntil(() => app.storage()["@hoorse:dev/session-streamed"] !== undefined, { timeout: 30_000 });
    await app.wait(300);
    expect(app.texts().some((text) => text.includes("Paragraph 10:") && text.includes("up to the cap"))).toBe(true);
    app.dispose();
  }, 120_000);
}
