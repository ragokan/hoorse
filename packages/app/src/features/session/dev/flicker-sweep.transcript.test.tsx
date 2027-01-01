// P5 flicker sweep, the session screen: the transcript while it streams, and the side panel opening and closing.
// Frame by frame on a manual clock (flicker-sweep-kit.ts, src/testing/frame-sweep.ts).
//   nsh test src/features/session/dev/flicker-sweep.transcript.test.tsx
import { expect, test } from "nsh/test";
import { fixtureIds } from "../../../core/fixtures";
import { findFlickers, recorder, type SweepProbe } from "../../../testing/frame-sweep";
import { warmUp } from "../../../testing/warm-up";
import { ENTRY, MAC, LAST_MESSAGE, openSwept, probeOf, report } from "./flicker-sweep-kit";

await warmUp(ENTRY, MAC);

const STREAMED_KEY = "@hoorse:dev/session-streamed";
const REPLY = Array.from({ length: 40 }, (_, i) => "Paragraph " + (i + 1) + ": the dispatcher now applies full jitter to each retry, so deliveries that failed together no longer wake at the same instant.\n\n").join("") + "```ts\nexport function backoff(attempt: number): number {\n  return attempt;\n}\n```\n";

test("transcript: a reply streams reasoning, a tool group and text; the composer, header and the last message hold", async () => {
  const app = await openSwept();
  const probe = probeOf(app);
  const rec = recorder(app, probe);
  const sid = fixtureIds.longTimeline;
  const event = async (name: string, payload: Record<string, unknown>, frames: number) => {
    rec.phase(name, true);
    await app.host.send("dev.session-work", { sessionID: sid, ...payload });
    await rec.run(frames);
  };
  rec.mark();
  rec.phase("settle", true);
  await rec.run(5);
  await event("begin", { op: "begin" }, 5);
  await event("reasoning", { op: "think", text: "Check the loop bounds before I touch the code.", stream: true }, 40);
  await event("tool group", { op: "tools", texts: ["ls src", "cat README.md"] }, 20);
  await event("tool running", { op: "toolrun", text: "npm test" }, 20);
  await event("tool done", { op: "toolok" }, 20);
  await event("end", { op: "end" }, 20);
  const flickers = findFlickers(rec.frames, probe, rec.phases);
  report("transcript reasoning, tools, end", rec.frames, flickers);
  expect(flickers).toEqual([]);
  app.dispose();
}, 240_000);

test("transcript: a long reply past the render cap streams in; the composer, header and the last message hold", async () => {
  const app = await openSwept();
  const probe = probeOf(app);
  const rec = recorder(app, probe);
  rec.mark();
  rec.phase("settle", true);
  await rec.run(5);
  rec.phase("stream", true);
  await app.host.send("dev.session-stream", { sessionID: fixtureIds.longTimeline, turns: 1, reply: REPLY });
  // Frame by frame until the stream ends (a waitUntil would move the clock without recording the frames).
  for (let i = 0; i < 4000 && app.storage()[STREAMED_KEY] === undefined; i++) await rec.step();
  await rec.run(20);
  const flickers = findFlickers(rec.frames, probe, rec.phases);
  report("transcript long reply", rec.frames, flickers);
  expect(flickers).toEqual([]);
  app.dispose();
}, 240_000);

test("side panel: opened and closed; the transcript's last message and the composer hold", async () => {
  const app = await openSwept();
  const probe: SweepProbe = {
    anchors: { header: "id:session-header", composer: "id:session-composer", transcript: "id:agent-stream-list" },
    texts: [LAST_MESSAGE],
  };
  const rec = recorder(app, probe);
  rec.mark();
  rec.phase("settle", true);
  await rec.run(5);
  rec.phase("open side panel", false);
  await app.press("id:side-panel-toggle");
  await rec.run(40);
  rec.phase("panel settled", true);
  await rec.run(20);
  rec.phase("close side panel", false);
  await app.press("id:side-panel-toggle");
  await rec.run(40);
  rec.phase("closed settled", true);
  await rec.run(20);
  const flickers = findFlickers(rec.frames, probe, rec.phases);
  report("side panel open and close", rec.frames, flickers);
  expect(flickers).toEqual([]);
  app.dispose();
}, 180_000);
