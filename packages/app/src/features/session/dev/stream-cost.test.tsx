// What a streamed chunk costs in the long chat, and what moving the pointer along the outline rail costs, whatever the chat holds.
// A streamed chunk in the long chat, whose live turn has tool call groups: a text chunk changes the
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

// A reasoning part streams word by word, and each word's paced reveal takes several frames. Its row is the same row throughout: a
// frame updates the row's text and builds no views. The row, its glyph and its chevron used to be built again by every frame
// (the "hidden" and "discloses" reads in the row ran again for each new text although their answers did not change): about
// 400 mount items and 440 ops a word, and the same for every thinking row at the start of every turn.
test("a reasoning part streaming updates its row in place: a word builds no views", async () => {
  const app = await open("./Entry.tsx", {
    platform: "macos",
    width: 1280,
    height: 900,
    storage: { "@hoorse:dev/session-route": fixtureIds.longTimeline, "@hoorse:dev/session-fixture": "{}" },
  });
  await app.waitFor("id:session-composer", { timeout: 20_000 });
  await app.wait(1500);
  const sessionID = fixtureIds.longTimeline;
  const send = (type: string, data: Record<string, unknown>) => app.host.send("dev.session-emit", { type, data });
  const at = { sessionID, assistantMessageID: "msg_reasoning_cost" };
  await send("session.inbox.enqueued", { sessionID, inboxID: "inbox_reasoning_cost", item: { type: "user", delivery: "queue", payload: { text: "Think about it" } } });
  await send("session.inbox.delivered", { sessionID, inboxID: "inbox_reasoning_cost" });
  await send("session.execution.started", { sessionID });
  await send("session.step.started", { ...at, agent: "build", model: { providerID: "claude-agent", id: "claude-opus-5-5" }, started: Date.now() });
  await app.wait(800);
  await send("session.reasoning.started", at);
  await send("session.reasoning.delta", { ...at, delta: "Check " });
  await app.wait(800);
  const rows = app.count("id:tool-call-badge-header");
  const before = app.workCounts();
  for (const word of ["the loop ", "bounds, ", "then run ", "the tests, ", "then read ", "the case."]) await send("session.reasoning.delta", { ...at, delta: word });
  await app.wait(800);
  const after = app.workCounts();
  const cost = { mountItems: after.mountItems - before.mountItems, ops: after.ops - before.ops, layouts: after.layouts - before.layouts };
  console.log("REASONING " + JSON.stringify(cost));
  expect(app.count("id:tool-call-badge-header")).toBe(rows);
  expect(cost.mountItems).toBeLessThan(120);
  expect(cost.ops).toBeLessThan(500);
  app.dispose();
}, 60_000);

// A turn's start builds its prompt, its tick on the outline rail and the working indicator (about 450 mount items on this chat), its end
// the footer and the rewind control of each prompt on screen (403), the next start also moves the footer from the stream's tail into
// its row (about 900). A row on screen whose condition is a plain function reading a prop is built again by each change (the pending
// edit's labels and open-file control, the prompt's bubble: 20 to 55 mount items each); a list whose keys follow the turn's state
// builds every row again (thousands).
test("a turn's end and the next turn's start build only what is new", async () => {
  const app = await open("./Entry.tsx", {
    platform: "macos",
    width: 1280,
    height: 900,
    storage: { "@hoorse:dev/session-route": fixtureIds.longTimeline, "@hoorse:dev/session-fixture": "{}", [BIG_KEY]: "200" },
  });
  await app.waitFor("id:session-composer", { timeout: 20_000 });
  await app.wait(1500);
  const sessionID = fixtureIds.longTimeline;
  const send = (type: string, data: Record<string, unknown>) => app.host.send("dev.session-emit", { type, data });
  const cost = async (events: () => Promise<void>) => {
    const before = app.workCounts();
    await events();
    await app.wait(800);
    const after = app.workCounts();
    return { mountItems: after.mountItems - before.mountItems, ops: after.ops - before.ops };
  };
  const at = { sessionID, assistantMessageID: "msg_boundary_1" };
  const first = await cost(async () => {
    await send("session.inbox.enqueued", { sessionID, inboxID: "inbox_boundary_1", item: { type: "user", delivery: "queue", payload: { text: "First turn" } } });
    await send("session.inbox.delivered", { sessionID, inboxID: "inbox_boundary_1" });
    await send("session.execution.started", { sessionID });
    await send("session.step.started", { ...at, agent: "build", model: { providerID: "claude-agent", id: "claude-opus-5-5" }, started: Date.now() });
  });
  await send("session.text.started", at);
  await send("session.text.delta", { ...at, delta: "A short reply." });
  await send("session.text.ended", { ...at, text: "A short reply." });
  await app.wait(800);
  const end = await cost(async () => {
    await send("session.step.ended", { ...at, finish: "stop", cost: 0.02, tokens: { input: 900, output: 240 } });
    await send("session.execution.succeeded", { sessionID });
  });
  const start = await cost(async () => {
    await send("session.inbox.enqueued", { sessionID, inboxID: "inbox_boundary_2", item: { type: "user", delivery: "queue", payload: { text: "Second turn" } } });
    await send("session.inbox.delivered", { sessionID, inboxID: "inbox_boundary_2" });
    await send("session.execution.started", { sessionID });
    await send("session.step.started", { sessionID, assistantMessageID: "msg_boundary_2", agent: "build", model: { providerID: "claude-agent", id: "claude-opus-5-5" }, started: Date.now() });
  });
  console.log("BOUNDARY " + JSON.stringify({ first, end, start }));
  expect(first.mountItems).toBeLessThan(460);
  expect(first.ops).toBeLessThan(480);
  expect(end.mountItems).toBeLessThan(430);
  expect(end.ops).toBeLessThan(900);
  expect(start.mountItems).toBeLessThan(1_200);
  expect(start.ops).toBeLessThan(1_400);
  app.dispose();
}, 60_000);

// A prompt that goes out takes the fork menu from every footer on screen until the send settles, and brings it back. The stats button
// beside it keeps its place in the run through that (its press slop is a getter): built again with each toggle, the footers cost 220 of the
// send's 504 mount items on this chat.
test("sending a prompt builds no footer's stats button again", async () => {
  const app = await open("./Entry.tsx", {
    platform: "macos",
    width: 1280,
    height: 900,
    storage: { "@hoorse:dev/session-route": fixtureIds.longTimeline, "@hoorse:dev/session-fixture": "{}", [BIG_KEY]: "200" },
  });
  await app.waitFor("id:session-composer", { timeout: 20_000 });
  await app.wait(1500);
  await app.type("id:message-input", "Check the retry metrics.");
  await app.wait(500);
  const before = app.workCounts();
  await app.keyboard.press("enter");
  await app.waitFor("text:Check the retry metrics.", { timeout: 10_000 });
  await app.wait(700);
  const after = app.workCounts();
  const send = { mountItems: after.mountItems - before.mountItems, ops: after.ops - before.ops };
  console.log("SEND " + JSON.stringify(send));
  expect(send.mountItems).toBeLessThan(380);
  expect(send.ops).toBeLessThan(900);
  app.dispose();
}, 60_000);

// The outline rail has a tick for every prompt, drawn together past 100 of them. Moving the pointer to the next tick changes the dock's band (the ticks
// within three of it): the other ticks must not run again, so the work does not grow with the prompts. Every tick
// used to rewrite its own style and class on each move (one write per tick: 79 with 61 prompts, 411 with 393).
test("moving the pointer along the outline rail touches the ticks near it only, however many prompts the chat has", async () => {
  const hoverCost = async (history: number) => {
    const storage = { "@hoorse:dev/session-route": fixtureIds.longTimeline, "@hoorse:dev/session-fixture": "{}", [BIG_KEY]: String(history) };
    const app = await open("./Entry.tsx", { clock: {}, platform: "macos", width: 1280, height: 900, storage });
    await app.waitFor("id:session-composer", { timeout: 20_000 });
    await app.clock!.runFor(1500);
    // The middle of the ticks that are views: every tick, or in the long chat the ones around the pointer.
    const middle = () => Math.floor(app.count("id:chat-outline-pill") / 2);
    await app.hover(middle() ? "id:chat-outline-pill >> nth=" + middle() : "id:chat-outline-strip");
    await app.clock!.runFor(600);
    const before = app.workCounts();
    await app.hover("id:chat-outline-pill >> nth=" + (middle() + 1));
    await app.clock!.runFor(600);
    const ops = app.workCounts().ops - before.ops;
    app.dispose();
    return ops;
  };
  const few = await hoverCost(200);
  const many = await hoverCost(2000);
  console.log("RAIL " + JSON.stringify({ few, many }));
  expect(few).toBeGreaterThan(0);
  expect(many).toBeLessThan(few + 30);
}, 120_000);
