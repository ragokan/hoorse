// Deltas that arrive while a page is read, and live after it: the daemon can build the page before
// it emits some of them, or after (the page is ahead of the stream). A part this client saw start
// holds its whole text: the page takes what it lacks (prefix and length). A tail (a part seen only
// from a later delta: after a reset, a chat opened mid-part) is placed by containment, then overlap
// (hoorse-mygo inflight_text.go). Live events
// then add only what their part lacks, and a start of a part the page holds opens none. Tool input
// and compaction deltas keep the page-wins rule: their ended event restores the text.
import { readyFixtureCore, until } from "../fixtures/test-helpers";
import { expect, test } from "nsh/test";
import { fixtureIds, fixtureTransport, type FakeTransport } from "../fixtures";
import type { AssistantContent, AssistantMessage, MessageInfo } from "../types";
import type { HostStore } from "./host-store";
import type { SessionTimeline } from "./session-timeline";
import { heldTextOnPage, lacking, overlap } from "./inflight-text";

async function ready() {
  const { core, host } = await readyFixtureCore({ offlineHost: false });
  return { core, host, fake: fixtureTransport(core) };
}

const ASSISTANT = "msg_zz_streaming";
const at = { sessionID: fixtureIds.idle, assistantMessageID: ASSISTANT };
const isPage = (path: string) => /\/session\/[^/]+\/message$/.test(path);

function step(fake: FakeTransport) {
  fake.emit("session.step.started", { ...at, agent: "build", model: { providerID: "anthropic", id: "claude" }, started: Date.now() });
}

/**
 * Holds the page reads open until `release`. `built`: the page is built as the read arrives, so
 * the deltas emitted while it is held are not in it; `after`: it is built on release, with them.
 */
function holdPages(fake: FakeTransport, mode: "built" | "after") {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  const remove = fake.addRoute(async (call, next) => {
    if (call.method !== "GET" || !isPage(call.path)) return undefined;
    if (mode === "after") await held;
    const answer = await next();
    await held;
    return answer;
  });
  const reads = () => fake.calls.filter((call) => isPage(call.path)).length;
  return {
    reads,
    release: () => {
      release();
      remove();
    },
  };
}

function assistant(timeline: SessionTimeline): AssistantMessage | undefined {
  return timeline.messages().find((item) => item.id === ASSISTANT) as AssistantMessage | undefined;
}
const texts = (timeline: SessionTimeline) => assistant(timeline)?.content.filter((part) => part.type === "text").map((part) => part.text);
const reasoning = (timeline: SessionTimeline) =>
  assistant(timeline)?.content.filter((part) => part.type === "reasoning").map((part) => part.text);
const fakeText = (fake: FakeTransport) =>
  (fake.timelines.get(fixtureIds.idle)!.messages.find((item: MessageInfo) => item.id === ASSISTANT) as AssistantMessage).content
    .filter((part) => part.type === "text")
    .map((part) => part.text);

/**
 * Answers page reads with the assistant message as `edit` makes it: the daemon's view of the
 * reply, which can be ahead of the stream (or read an open part as ""). Returns the removal.
 */
function pageShows(fake: FakeTransport, edit: (message: AssistantMessage) => AssistantMessage) {
  return fake.addRoute(async (call, next) => {
    if (call.method !== "GET" || !isPage(call.path)) return undefined;
    const answer = await next();
    const body = answer.body as { encoding: "json"; data: { data: MessageInfo[] } };
    const data = body.data.data.map((item) => (item.id === ASSISTANT ? edit(item as AssistantMessage) : item));
    return { ...answer, body: { ...body, data: { ...body.data, data } } };
  });
}

/** The page's `kind` parts of the assistant message read as `text` (all of them). */
const partsRead = (kind: "text" | "reasoning", text: string) => (message: AssistantMessage) => ({
  ...message,
  content: message.content.map((part) => (part.type === kind ? { ...part, text } : part)),
});

async function opened(host: HostStore) {
  const timeline = host.openSession(fixtureIds.idle);
  await until(() => timeline.state() === "ready", "the timeline");
  return timeline;
}

test("a tail in a chat opened mid-part: the delta the page doesn't show is applied", async () => {
  const { core, host, fake } = await ready();
  step(fake);
  fake.emit("session.text.started", { ...at, ordinal: 0 });
  fake.emit("session.text.delta", { ...at, ordinal: 0, delta: "He" });
  const hold = holdPages(fake, "built");
  const timeline = host.openSession(fixtureIds.idle);
  await until(() => hold.reads() > 0, "the page read");
  fake.emit("session.text.delta", { ...at, ordinal: 0, delta: "llo" });
  hold.release();
  await until(() => timeline.state() === "ready", "the timeline");
  expect(texts(timeline)).toEqual(["Hello"]);
  core.dispose();
});

test("reasoning that starts during the read shows its deltas, not an empty part", async () => {
  const { core, host, fake } = await ready();
  const timeline = await opened(host);
  step(fake);
  const hold = holdPages(fake, "built");
  const before = hold.reads();
  const load = timeline.load();
  await until(() => hold.reads() > before, "the page read");
  // The page holds the message without the part; its start and deltas land during the read.
  fake.emit("session.reasoning.started", { ...at, ordinal: 0 });
  fake.emit("session.reasoning.delta", { ...at, ordinal: 0, delta: "king" });
  fake.emit("session.reasoning.delta", { ...at, ordinal: 0, delta: " hard" });
  hold.release();
  await load;
  expect(reasoning(timeline)).toEqual(["king hard"]);
  core.dispose();
});

test("an open reasoning part the page reads empty takes the deltas of the read", async () => {
  const { core, host, fake } = await ready();
  step(fake);
  fake.emit("session.reasoning.started", { ...at, ordinal: 0 });
  // The page reads the open part as "" (OpenCode publishes no reasoning before its end).
  const hold = holdPages(fake, "built");
  const timeline = host.openSession(fixtureIds.idle);
  await until(() => hold.reads() > 0, "the page read");
  fake.emit("session.reasoning.delta", { ...at, ordinal: 0, delta: "king" });
  fake.emit("session.reasoning.delta", { ...at, ordinal: 0, delta: " hard" });
  hold.release();
  await until(() => timeline.state() === "ready", "the timeline");
  expect(reasoning(timeline)).toEqual(["king hard"]);
  core.dispose();
});

test("a delta the page already shows isn't applied twice (seen from its start, and a tail)", async () => {
  const { core, host, fake } = await ready();
  const timeline = await opened(host);
  step(fake);
  fake.emit("session.text.started", { ...at, ordinal: 0 });
  fake.emit("session.text.delta", { ...at, ordinal: 0, delta: "He" });
  let hold = holdPages(fake, "after");
  let before = hold.reads();
  const load = timeline.load();
  await until(() => hold.reads() > before, "the page read");
  fake.emit("session.text.delta", { ...at, ordinal: 0, delta: "llo" });
  hold.release();
  await load;
  expect(texts(timeline)).toEqual(["Hello"]);

  // The same for a tail: after a reset, the page is built after the delta.
  hold = holdPages(fake, "after");
  before = hold.reads();
  fake.frame({ type: "reset", reason: "reconnect" });
  await until(() => hold.reads() > before, "the read after the reset");
  fake.emit("session.text.delta", { ...at, ordinal: 0, delta: " world" });
  hold.release();
  await until(() => !timeline.reading(), "the catch-up");
  expect(texts(timeline)).toEqual(["Hello world"]);
  core.dispose();
});

test("a tail whose delta the page shows by coincidence: the known limit, fixed by the part's end", async () => {
  const { core, host, fake } = await ready();
  const timeline = await opened(host);
  step(fake);
  fake.emit("session.text.started", { ...at, ordinal: 0 });
  fake.emit("session.text.delta", { ...at, ordinal: 0, delta: "go " });
  const hold = holdPages(fake, "built");
  const before = hold.reads();
  fake.frame({ type: "reset", reason: "reconnect" });
  await until(() => hold.reads() > before, "the read after the reset");
  // Both land after the page was built ("go "), but a tail can't tell: "go " looks read.
  fake.emit("session.text.delta", { ...at, ordinal: 0, delta: "go " });
  fake.emit("session.text.delta", { ...at, ordinal: 0, delta: "go" });
  hold.release();
  await until(() => !timeline.reading(), "the catch-up");
  expect(fakeText(fake)).toEqual(["go go go"]);
  expect(texts(timeline)).toEqual(["go go"]);
  fake.emit("session.text.ended", { ...at, ordinal: 0, text: "go go go" });
  expect(texts(timeline)).toEqual(["go go go"]);
  core.dispose();
});

test("tool input deltas keep the page-wins rule: the page's input until the input ends", async () => {
  const { core, host, fake } = await ready();
  const timeline = await opened(host);
  step(fake);
  fake.emit("session.tool.input.started", { ...at, id: "call_1", name: "shell" });
  fake.emit("session.tool.input.delta", { ...at, id: "call_1", delta: '{"cmd":' });
  const hold = holdPages(fake, "built");
  const before = hold.reads();
  const load = timeline.load();
  await until(() => hold.reads() > before, "the page read");
  fake.emit("session.tool.input.delta", { ...at, id: "call_1", delta: '"ls"}' });
  hold.release();
  await load;
  const tool = () => assistant(timeline)!.content.find((part) => part.type === "tool") as { state: { input: unknown } };
  expect(tool().state.input).toBe('{"cmd":');
  fake.emit("session.tool.input.ended", { ...at, id: "call_1", text: '{"cmd":"ls"}' });
  expect(tool().state.input).toBe('{"cmd":"ls"}');
  core.dispose();
});

test("compaction deltas keep their rule: they name no message, so they apply on top of the page", async () => {
  const { core, host, fake } = await ready();
  const timeline = await opened(host);
  fake.emit("session.compaction.started", { sessionID: fixtureIds.idle, reason: "auto" });
  fake.emit("session.compaction.delta", { sessionID: fixtureIds.idle, text: "Sum" });
  const hold = holdPages(fake, "built");
  const before = hold.reads();
  const load = timeline.load();
  await until(() => hold.reads() > before, "the page read");
  fake.emit("session.compaction.delta", { sessionID: fixtureIds.idle, text: "mary" });
  hold.release();
  await load;
  const summary = () => (timeline.messages().findLast((item) => item.type === "compaction") as { summary: string }).summary;
  expect(summary()).toBe("Summary");
  fake.emit("session.compaction.ended", { sessionID: fixtureIds.idle, reason: "auto", text: "Summary." });
  expect(summary()).toBe("Summary.");
  core.dispose();
});
// ---- Edge cases each of the three ports got wrong once (Hoorse c984a80de2, hoorse-mygo) ----

test("a tail the page is ahead of: the rest of it the page shows arrives live and adds nothing", async () => {
  const { core, host, fake } = await ready();
  const timeline = await opened(host);
  step(fake);
  fake.emit("session.text.started", { ...at, ordinal: 0 });
  fake.emit("session.text.delta", { ...at, ordinal: 0, delta: "I like " });
  const hold = holdPages(fake, "built");
  const ahead = pageShows(fake, partsRead("text", "I like the cat"));
  const before = hold.reads();
  fake.frame({ type: "reset", reason: "reconnect" });
  await until(() => hold.reads() > before, "the read after the reset");
  fake.emit("session.text.delta", { ...at, ordinal: 0, delta: "the " });
  hold.release();
  await until(() => !timeline.reading(), "the catch-up");
  ahead();
  // The tail "the " is held whole by the page ahead; its last letter "t" must not align and append it again.
  expect(texts(timeline)).toEqual(["I like the cat"]);
  fake.emit("session.text.delta", { ...at, ordinal: 0, delta: "cat" });
  expect(texts(timeline)).toEqual(["I like the cat"]);
  fake.emit("session.text.delta", { ...at, ordinal: 0, delta: "!" });
  expect(texts(timeline)).toEqual(["I like the cat!"]);
  core.dispose();
});

for (const ordinal of [true, false]) {
  const named = (data: Record<string, unknown>) => (ordinal ? { ...data, ordinal: 0 } : data);
  const how = ordinal ? "with ordinals" : "without ordinals";

  test(`a page ahead of the stream: the deltas it already shows arrive live and add nothing (${how})`, async () => {
    const { core, host, fake } = await ready();
    const timeline = await opened(host);
    step(fake);
    fake.emit("session.text.started", named(at));
    fake.emit("session.text.delta", named({ ...at, delta: "He" }));
    // "llo" was emitted before the daemon built the page, and is still on its way.
    const ahead = pageShows(fake, partsRead("text", "Hello"));
    await timeline.load();
    ahead();
    expect(texts(timeline)).toEqual(["Hello"]);
    fake.emit("session.text.delta", named({ ...at, delta: "llo" }));
    expect(texts(timeline)).toEqual(["Hello"]);
    fake.emit("session.text.delta", named({ ...at, delta: "!" }));
    expect(texts(timeline)).toEqual(["Hello!"]);
    core.dispose();
  });

  test(`a start the page already holds, buffered during the read, opens no second part (${how})`, async () => {
    const { core, host, fake } = await ready();
    const timeline = await opened(host);
    step(fake);
    const hold = holdPages(fake, "after");
    const before = hold.reads();
    const load = timeline.load();
    await until(() => hold.reads() > before, "the page read");
    fake.emit("session.text.started", named(at));
    fake.emit("session.text.delta", named({ ...at, delta: "Hel" }));
    hold.release();
    await load;
    expect(texts(timeline)).toEqual(["Hel"]);
    fake.emit("session.text.delta", named({ ...at, delta: "lo" }));
    expect(texts(timeline)).toEqual(["Hello"]);
    core.dispose();
  });

  test(`a start the page already holds, arriving live after it, opens no second part (${how})`, async () => {
    const { core, host, fake } = await ready();
    const timeline = await opened(host);
    step(fake);
    // The daemon already has the part when it builds the page; its start is still on its way.
    const ahead = pageShows(fake, (message) => ({ ...message, content: [...message.content, { type: "text", text: "Hel" }] }));
    await timeline.load();
    ahead();
    expect(texts(timeline)).toEqual(["Hel"]);
    fake.emit("session.text.started", named(at));
    fake.emit("session.text.delta", named({ ...at, delta: "Hel" }));
    expect(texts(timeline)).toEqual(["Hel"]);
    fake.emit("session.text.delta", named({ ...at, delta: "lo" }));
    expect(texts(timeline)).toEqual(["Hello"]);
    core.dispose();
  });

  test(`repeated words: page "go " and "go" received during the read show "go go" (${how})`, async () => {
    const { core, host, fake } = await ready();
    const timeline = await opened(host);
    step(fake);
    fake.emit("session.text.started", named(at));
    fake.emit("session.text.delta", named({ ...at, delta: "go " }));
    const hold = holdPages(fake, "built");
    const before = hold.reads();
    const load = timeline.load();
    await until(() => hold.reads() > before, "the page read");
    fake.emit("session.text.delta", named({ ...at, delta: "go" }));
    expect(texts(timeline)).toEqual(["go go"]);
    hold.release();
    await load;
    expect(texts(timeline)).toEqual(["go go"]);
    fake.emit("session.text.delta", named({ ...at, delta: "!" }));
    expect(texts(timeline)).toEqual(["go go!"]);
    core.dispose();
  });
}

test("reasoning the page reads empty shows the held text the moment the page lands (a tail, a resumed stream)", async () => {
  const { core, host, fake } = await ready();
  step(fake);
  fake.emit("session.reasoning.started", { ...at, ordinal: 0 });
  // Opened after the part started: its deltas are a tail.
  const timeline = await opened(host);
  fake.emit("session.reasoning.delta", { ...at, ordinal: 0, delta: "think" });
  fake.emit("session.reasoning.delta", { ...at, ordinal: 0, delta: " more" });
  expect(reasoning(timeline)).toEqual(["think more"]);
  // The stream drops and resumes with the chat to read again; OpenCode reads the open part as "".
  const empty = pageShows(fake, partsRead("reasoning", ""));
  const before = fake.calls.filter((call) => isPage(call.path)).length;
  fake.frame({ type: "disconnected" });
  fake.frame({ type: "resumed", added: { discovery: false, folders: [], sessions: [fixtureIds.idle] } });
  await until(() => fake.calls.filter((call) => isPage(call.path)).length > before && !timeline.reading(), "the read after the resume");
  empty();
  expect(reasoning(timeline)).toEqual(["think more"]);
  fake.emit("session.reasoning.delta", { ...at, ordinal: 0, delta: "!" });
  expect(reasoning(timeline)).toEqual(["think more!"]);
  core.dispose();
});

test("reasoning seen from its start, read empty after a resume, shows the held text as the page lands", async () => {
  const { core, host, fake } = await ready();
  const timeline = await opened(host);
  step(fake);
  fake.emit("session.reasoning.started", { ...at, ordinal: 0 });
  fake.emit("session.reasoning.delta", { ...at, ordinal: 0, delta: "think" });
  const empty = pageShows(fake, partsRead("reasoning", ""));
  const before = fake.calls.filter((call) => isPage(call.path)).length;
  fake.frame({ type: "disconnected" });
  fake.frame({ type: "resumed", added: { discovery: false, folders: [], sessions: [fixtureIds.idle] } });
  await until(() => fake.calls.filter((call) => isPage(call.path)).length > before && !timeline.reading(), "the read after the resume");
  empty();
  expect(reasoning(timeline)).toEqual(["think"]);
  core.dispose();
});

test("a later part without an ordinal still opens after a page ahead of the stream", async () => {
  const { core, host, fake } = await ready();
  const timeline = await opened(host);
  step(fake);
  const ahead = pageShows(fake, (message) => ({ ...message, content: [...message.content, { type: "text", text: "Hel" }] }));
  await timeline.load();
  ahead();
  fake.emit("session.text.started", at);
  fake.emit("session.text.delta", { ...at, delta: "Hel" });
  fake.emit("session.text.delta", { ...at, delta: "lo" });
  fake.emit("session.tool.input.started", { ...at, id: "call_1", name: "shell" });
  fake.emit("session.text.started", at);
  fake.emit("session.text.delta", { ...at, delta: "Bye" });
  expect(texts(timeline)).toEqual(["Hello", "Bye"]);
  core.dispose();
});

// ---- Store test: "a delta that lands between a page's build and its write",
// ---- and the several-parts cases next to it ----

test("reasoning seen from its start over an empty page", async () => {
  const { core, host, fake } = await ready();
  const timeline = await opened(host);
  step(fake);
  fake.emit("session.reasoning.started", { ...at, ordinal: 0 });
  fake.emit("session.reasoning.delta", { ...at, ordinal: 0, delta: "Thin" });
  const hold = holdPages(fake, "built");
  const empty = pageShows(fake, partsRead("reasoning", ""));
  const before = hold.reads();
  const load = timeline.load();
  await until(() => hold.reads() > before, "the page read");
  fake.emit("session.reasoning.delta", { ...at, ordinal: 0, delta: "king" });
  hold.release();
  await load;
  empty();
  expect(reasoning(timeline)).toEqual(["Thinking"]);
  core.dispose();
});

test("the delta of text first seen mid-part", async () => {
  const { core, host, fake } = await ready();
  step(fake);
  const blank = pageShows(fake, (message) => ({ ...message, content: [{ type: "text", text: "" }] }));
  const timeline = await opened(host);
  blank();
  fake.emit("session.text.delta", { ...at, ordinal: 0, delta: "e" });
  expect(texts(timeline)).toEqual(["e"]);
  const hold = holdPages(fake, "built");
  const page = pageShows(fake, (message) => ({ ...message, content: [{ type: "text", text: "He" }] }));
  const before = hold.reads();
  const load = timeline.load();
  await until(() => hold.reads() > before, "the page read");
  fake.emit("session.text.delta", { ...at, ordinal: 0, delta: " wor" });
  hold.release();
  await load;
  page();
  expect(texts(timeline)).toEqual(["He wor"]);
  fake.emit("session.text.delta", { ...at, ordinal: 0, delta: "ld" });
  expect(texts(timeline)).toEqual(["He world"]);
  core.dispose();
});

test("the delta of text after a stream reset, and the delta after it", async () => {
  const { core, host, fake } = await ready();
  const timeline = await opened(host);
  step(fake);
  fake.emit("session.text.started", { ...at, ordinal: 0 });
  fake.emit("session.text.delta", { ...at, ordinal: 0, delta: "He" });
  const hold = holdPages(fake, "built");
  const before = hold.reads();
  fake.frame({ type: "reset", reason: "reconnect" });
  await until(() => hold.reads() > before, "the read after the reset");
  fake.emit("session.text.delta", { ...at, ordinal: 0, delta: "llo" });
  hold.release();
  await until(() => timeline.syncState() === null && !timeline.reading(), "the catch-up");
  expect(texts(timeline)).toEqual(["Hello"]);
  fake.emit("session.text.delta", { ...at, ordinal: 0, delta: " there" });
  expect(texts(timeline)).toEqual(["Hello there"]);
  core.dispose();
});

test("the deltas of reasoning after a stream reset", async () => {
  const { core, host, fake } = await ready();
  const timeline = await opened(host);
  step(fake);
  fake.emit("session.reasoning.started", { ...at, ordinal: 0 });
  fake.emit("session.reasoning.delta", { ...at, ordinal: 0, delta: "Thin" });
  const hold = holdPages(fake, "built");
  const empty = pageShows(fake, partsRead("reasoning", ""));
  const before = hold.reads();
  fake.frame({ type: "reset", reason: "reconnect" });
  await until(() => hold.reads() > before, "the read after the reset");
  fake.emit("session.reasoning.delta", { ...at, ordinal: 0, delta: "king" });
  fake.emit("session.reasoning.delta", { ...at, ordinal: 0, delta: " hard" });
  hold.release();
  await until(() => !timeline.reading(), "the catch-up");
  empty();
  expect(reasoning(timeline)).toEqual(["king hard"]);
  fake.emit("session.reasoning.delta", { ...at, ordinal: 0, delta: "!" });
  expect(reasoning(timeline)).toEqual(["king hard!"]);
  core.dispose();
});

test("restores the last text part and the last open reasoning part, and no other", async () => {
  const { core, host, fake } = await ready();
  const reasoningPart = (text: string, completed?: number): AssistantContent => ({
    type: "reasoning",
    text,
    time: { created: 2, ...(completed ? { completed } : {}) },
  });
  const toolPart: AssistantContent = {
    type: "tool",
    id: "call_1",
    name: "shell",
    time: { created: 2 },
    state: { status: "completed", input: {}, content: [], metadata: {} },
  };
  const firstContent: AssistantContent[] = [
    reasoningPart("Done thinking", 3),
    { type: "text", text: "Earlier" },
    toolPart,
    reasoningPart(""),
    { type: "text", text: "" },
  ];
  const pageContent: AssistantContent[] = [
    reasoningPart("Done thinking", 3),
    { type: "text", text: "Earlier" },
    toolPart,
    reasoningPart(""),
    { type: "text", text: "He" },
  ];
  step(fake);
  const first = pageShows(fake, (message) => ({ ...message, content: firstContent }));
  const timeline = await opened(host);
  first();
  const shown = () => assistant(timeline)?.content.map((part) => (part.type === "tool" ? "tool" : part.text));
  fake.emit("session.reasoning.delta", { ...at, ordinal: 1, delta: "Thin" });
  fake.emit("session.text.delta", { ...at, ordinal: 1, delta: "e" });
  expect(shown()).toEqual(["Done thinking", "Earlier", "tool", "Thin", "e"]);
  const hold = holdPages(fake, "built");
  const page = pageShows(fake, (message) => ({ ...message, content: pageContent }));
  const before = hold.reads();
  const load = timeline.load();
  await until(() => hold.reads() > before, "the page read");
  fake.emit("session.reasoning.delta", { ...at, ordinal: 1, delta: "king" });
  fake.emit("session.text.delta", { ...at, ordinal: 1, delta: "llo" });
  hold.release();
  await load;
  page();
  expect(shown()).toEqual(["Done thinking", "Earlier", "tool", "Thinking", "Hello"]);
  core.dispose();
});

test("leaves a finished message as its page reads", async () => {
  const { core, host, fake } = await ready();
  step(fake);
  const blank = pageShows(fake, (message) => ({ ...message, content: [{ type: "text", text: "" }] }));
  const timeline = await opened(host);
  blank();
  fake.emit("session.text.delta", { ...at, ordinal: 0, delta: "xyz" });
  // Held as a tail: the page's unfinished twin would take it.
  expect(texts(timeline)).toEqual(["xyz"]);
  const done = pageShows(fake, (message) => ({
    ...message,
    time: { ...message.time, completed: Date.now() },
    content: [{ type: "text", text: "Done" }],
  }));
  await timeline.load();
  done();
  expect(texts(timeline)).toEqual(["Done"]);
  core.dispose();
});

// hoorse-mygo inflight_text_test.go `TestHeldTextOnAPage`: a part seen from its start is compared exactly, a tail by containment.
test("held text on a page: whole by prefix and length, a tail by containment before the overlap", () => {
  const cases: [name: string, shown: string, held: string, whole: boolean, want: string][] = [
    ["whole: the page is a shorter start of it", "go ", "go go", true, "go go"],
    ["whole: repeats cannot fool the prefix test", "go", "go go", true, "go go"],
    ["whole: the page holds it all", "go go", "go go", true, "go go"],
    ["whole: the page is ahead", "go go go", "go go", true, "go go go"],
    ["whole: the page is not a start of it", "stop", "go go", true, "stop"],
    ["whole: the page shows nothing", "", "think", true, "think"],
    ["tail: the page shows nothing", "", "loop", false, "loop"],
    ["tail: the page ends with the whole tail", "Check the loop", "loop", false, "Check the loop"],
    ["tail: the page ends with the start of it", "Check the lo", "loop bounds", false, "Check the loop bounds"],
    ["tail: nothing in common", "He", "llo", false, "Hello"],
    ["tail: a start of it repeated at the page's end is completed", "go ", "go go", false, "go go"],
    ["tail: a repeat the page holds is taken as held", "go ", "go", false, "go "],
    ["tail: a repeat that ends the page is taken as held", "go", "go", false, "go"],
    ["tail: a page ahead, its last letter the tail's first, is not doubled", "I like the cat", "the ", false, "I like the cat"],
    ["tail: a page ahead holding it whole, its last letter its first", "a b c a", "a b", false, "a b c a"],
    ["tail: the page holds it whole inside a longer page", "Hello world foo", "llo", false, "Hello world foo"],
    ["tail: nothing held", "kept", "", false, "kept"],
  ];
  for (const [name, shown, held, whole, want] of cases) expect([name, heldTextOnPage(shown, { text: held, whole })]).toEqual([name, want]);
});

test("overlap is the longest start of the tail the page ends with", () => {
  const cases: [string, string, number][] = [
    ["abc", "abc", 3],
    ["xxab", "abcd", 2],
    ["abc", "xyz", 0],
    ["", "ab", 0],
    ["aaa", "aaab", 3],
    ["héllo wör", "wörld", 3],
  ];
  for (const [shown, tail, want] of cases) expect([shown, tail, overlap(shown, tail)]).toEqual([shown, tail, want]);
});

// Hoorse's inflight-text.ts `lacking` (`held` includes the delta), as `route` uses it for live deltas.
test("what a live delta adds: what the part lacks, nothing while a page ahead of it shows it", () => {
  const cases: [name: string, shown: string, held: string, whole: boolean, delta: string, want: string | undefined][] = [
    ["whole: in step", "He", "Hello", true, "llo", "llo"],
    ["whole: the page is ahead", "Hello", "Hello", true, "llo", undefined],
    ["whole: the page is further ahead", "Hello world", "Hello", true, "llo", undefined],
    ["whole: caught up", "Hello", "Hello!", true, "!", "!"],
    ["whole: the part lags", "He", "Hello!", true, "!", "llo!"],
    ["whole: differs (applies as it came; Hoorse drops it)", "Hallo", "Hello!", true, "!", "!"],
    ["tail: in step", "I like the", "the cat", false, " cat", " cat"],
    ["tail: the page ends with it", "I like the cat", "the cat", false, "cat", undefined],
    ["tail: a part shown empty takes the tail", "", "think more", false, " more", "think more"],
    ["tail: the page lacks some of it", "I like th", "the cat", false, " cat", "e cat"],
    ["tail, no delta: the page holds it whole, its last letter its first", "a b c a", "a b", false, "", undefined],
    ["tail, no delta: the page's last letter is the tail's first", "I like the cat", "the ", false, "", undefined],
    ["tail, no delta: the page holds it inside a longer page", "Hello world foo", "llo", false, "", undefined],
    ["tail, no delta: the page is behind it", "He", "llo", false, "", "llo"],
  ];
  for (const [name, shown, held, whole, delta, want] of cases)
    expect([name, lacking(shown, { text: held, whole }, delta) ?? null]).toEqual([name, want ?? null]);
});
