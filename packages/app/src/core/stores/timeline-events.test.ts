import { readyFixtureCore, until } from "../fixtures/test-helpers";
import { afterEach, expect, test, describe } from "nsh/test";
import { computed } from "nsh";
import { fixtureIds, fixtureTransport, type FakeTransport, fixtureLink, disposeFixtureCores } from "../fixtures";
import { chatStreamWork, createChatStream, type ChatRow } from "../model/rows";
import { loadStoredOriginal } from "../media";
import type { AssistantMessage, InboxItem, MessageInfo } from "../types";
import type { HostStore } from "./host-store";
import type { SessionTimeline } from "./session-timeline";

afterEach(disposeFixtureCores);

async function ready() {
  const { core, host } = await readyFixtureCore({ offlineHost: false });
  return { core, host, fake: fixtureTransport(core) };
}

describe("reasoning in a timeline", () => {
  const ASSISTANT = "msg_zz_thinking";
  const at = { sessionID: fixtureIds.idle, assistantMessageID: ASSISTANT };

  /** Starts a step that thinks "Check the " before anyone opens the chat. */
  function thinking(fake: FakeTransport) {
    fake.emit("session.step.started", { ...at, agent: "build", model: { providerID: "anthropic", id: "claude" }, started: Date.now() });
    fake.emit("session.reasoning.started", at);
    fake.emit("session.reasoning.delta", { ...at, delta: "Check the " });
  }

  /** The fake's copy as OpenCode 2.4.5 answers a page: an open reasoning part reads "". */
  function readsAsOpenCode(fake: FakeTransport) {
    const state = fake.timelines.get(fixtureIds.idle)!;
    const messages = state.messages.map((message) =>
      message.type === "assistant"
        ? { ...message, content: message.content.map((part) => (part.type === "reasoning" && !part.time?.completed ? { ...part, text: "" } : part)) }
        : message,
    );
    fake.timelines.set(fixtureIds.idle, { ...state, messages });
  }

  function reasoning(timeline: SessionTimeline) {
    const message = timeline.messages().find((item) => item.id === ASSISTANT) as AssistantMessage | undefined;
    return message?.content.filter((part) => part.type === "reasoning").map((part) => ({ text: part.text, done: part.time?.completed !== undefined }));
  }

  test("a chat opened mid-reasoning shows it from the next chunk, and the whole part when it ends", async () => {
    const { core, host, fake } = await ready();
    thinking(fake);
    readsAsOpenCode(fake);
    const timeline = host.openSession(fixtureIds.idle);
    await until(() => timeline.state() === "ready", "the timeline");
    expect(reasoning(timeline)).toEqual([{ text: "", done: false }]);

    fake.emit("session.reasoning.delta", { ...at, delta: "loop bounds" });
    expect(reasoning(timeline)).toEqual([{ text: "loop bounds", done: false }]);
    fake.emit("session.reasoning.ended", { ...at, text: "Check the loop bounds" });
    expect(reasoning(timeline)).toEqual([{ text: "Check the loop bounds", done: true }]);
    // No open part: a stray delta is dropped, not opened as a new part.
    fake.emit("session.reasoning.delta", { ...at, delta: " again" });
    expect(reasoning(timeline)).toEqual([{ text: "Check the loop bounds", done: true }]);
  });

  test("a read the chat starts again keeps the reasoning it shows; one after a lost stream starts from the next chunk", async () => {
    const { core, host, fake } = await ready();
    thinking(fake);
    const timeline = host.openSession(fixtureIds.idle);
    await until(() => timeline.state() === "ready", "the timeline");
    fake.emit("session.reasoning.delta", { ...at, delta: "loop" });
    expect(reasoning(timeline)).toEqual([{ text: "Check the loop", done: false }]);

    readsAsOpenCode(fake);
    await timeline.load();
    expect(reasoning(timeline)).toEqual([{ text: "Check the loop", done: false }]);
    fake.emit("session.reasoning.delta", { ...at, delta: " bounds" });
    expect(reasoning(timeline)).toEqual([{ text: "Check the loop bounds", done: false }]);

    // A reset can skip deltas: the held text goes, and the reasoning shows again from the next chunk.
    readsAsOpenCode(fake);
    fake.frame({ type: "reset", reason: "reconnect" });
    await until(() => reasoning(timeline)?.[0]?.text === "", "the read after the reset");
    fake.emit("session.reasoning.delta", { ...at, delta: ", then" });
    expect(reasoning(timeline)).toEqual([{ text: ", then", done: false }]);
  });
});

describe("timeline stream", () => {
  async function open(id: string = fixtureIds.idle) {
    const { core, host } = await readyFixtureCore({ offlineHost: false });
    const timeline = host.openSession(id);
    await until(() => timeline.state() === "ready", "the timeline");
    return { core, host, timeline, fake: fixtureTransport(core), id };
  }

  function prompt(sessionID: string, id: string, delivery: "queue" | "steer", text: string): InboxItem {
    return { id, sessionID, type: "user", delivery, time: { created: Date.now() }, payload: { text } } as InboxItem;
  }

  function streamTexts(timeline: { stream(): { items: readonly unknown[]; head: readonly unknown[] } }): string[] {
    const snapshot = timeline.stream();
    return [...snapshot.items, ...snapshot.head]
      .filter((item) => (item as { kind?: string }).kind === "user_message")
      .map((item) => (item as { text: string }).text);
  }

  test("a queued prompt stays out of stream() and messageIDs(); a steering prompt shows in both", async () => {
    const { core, timeline, id } = await open();
    timeline.admit(prompt(id, "msg_zz_queued", "queue", "Later: update the changelog."));
    timeline.admit(prompt(id, "msg_zz_steer", "steer", "Also check the docs."));
    // messages() still materializes both (the composer's queue reads inbox()).
    const materialized = timeline.messages().map((message) => message.id);
    expect(materialized).toContain("msg_zz_queued");
    expect(materialized).toContain("msg_zz_steer");
    expect(timeline.messageIDs()).toContain("msg_zz_steer");
    expect(timeline.messageIDs()).not.toContain("msg_zz_queued");
    expect(streamTexts(timeline)).toContain("Also check the docs.");
    expect(streamTexts(timeline)).not.toContain("Later: update the changelog.");
  });

  test("a steer the turn ended without is not drawn as sent; one sent after it is", async () => {
    const { timeline, fake, id } = await open();
    fake.emit("session.execution.started", { sessionID: id });
    timeline.admit(prompt(id, "msg_zz_left", "steer", "Also check the docs."));
    expect(streamTexts(timeline)).toContain("Also check the docs.");
    // Stop: the turn ends and the steer stays in the inbox.
    fake.emit("session.execution.interrupted", { sessionID: id, reason: "user" });
    expect(streamTexts(timeline)).not.toContain("Also check the docs.");
    expect(timeline.messageIDs()).not.toContain("msg_zz_left");
    // A prompt admitted after the turn ended is on its way, not left behind.
    timeline.admit({ ...prompt(id, "msg_zz_new", "steer", "And the changelog."), time: { created: Date.now() + 1000 } } as InboxItem);
    expect(streamTexts(timeline)).toContain("And the changelog.");
    expect([...timeline.unsent()]).toEqual(["msg_zz_left"]);
  });

  test("the history epoch holds for new messages and prompts, and moves when a message leaves", async () => {
    const { core, timeline, fake, id } = await open();
    expect(timeline.historyEpoch()).toBe(`${id}:0`);
    timeline.admit(prompt(id, "msg_zz_queued", "queue", "Later."));
    timeline.admit(prompt(id, "msg_zz_steer", "steer", "Now."));
    expect(timeline.historyEpoch()).toBe(`${id}:0`);
    // Rewritten history: the host no longer has the last message (a revert, a compaction).
    const state = fake.timelines.get(id)!;
    const dropped = state.messages[state.messages.length - 1]!.id;
    fake.timelines.set(id, { ...state, messages: state.messages.slice(0, -1) });
    await timeline.load();
    expect(timeline.messageIDs()).not.toContain(dropped);
    expect(timeline.historyEpoch()).toBe(`${id}:1`);
    await timeline.load();
    expect(timeline.historyEpoch()).toBe(`${id}:1`);
  });

  test("older pages keep the epoch", async () => {
    const { core, timeline, id } = await open(fixtureIds.longTimeline);
    const epoch = timeline.historyEpoch();
    expect(timeline.hasOlder()).toBe(true);
    const before = timeline.messageIDs().length;
    await timeline.loadOlder();
    expect(timeline.messageIDs().length).toBeGreaterThan(before);
    expect(timeline.historyEpoch()).toBe(epoch);
    expect(epoch).toBe(`${id}:0`);
  });

  test("messageIDs follows the messages when a chat left away trims its history", async () => {
    const { core, timeline } = await open(fixtureIds.longTimeline);
    for (let i = 0; i < 8 && timeline.hasOlder(); i++) await timeline.loadOlder();
    const loaded = timeline.messages().length;
    expect(loaded).toBeGreaterThan(20);
    timeline.setAway(true);
    await until(() => timeline.messages().length < loaded, "the away trim");
    expect(timeline.messageIDs()).toEqual(timeline.messages().map((message) => message.id));
  });

  function retryNotices(timeline: SessionTimeline) {
    const snapshot = timeline.stream();
    return [...snapshot.items, ...snapshot.head].filter((item) => item.kind === "notification" && item.message.startsWith("Retrying")).length;
  }
  function retryNoticeRows(timeline: SessionTimeline) {
    return timeline.rows().filter((row) => row.kind === "notification" && row.props.message.startsWith("Retrying")).length;
  }
  function startRetrying(fake: FakeTransport, assistantMessageID: string, wait = 1000) {
    const at = { sessionID: fixtureIds.idle, assistantMessageID };
    fake.emit("session.step.started", { ...at, agent: "build", model: { providerID: "anthropic", id: "claude" }, started: Date.now() });
    fake.emit("session.text.started", at);
    fake.emit("session.text.delta", { ...at, delta: "hello" });
    fake.emit("session.retry.scheduled", { ...at, attempt: 2, at: Date.now() + wait, error: { type: "rate", message: "slow" } });
    return at;
  }

  test("a retry notice leaves the stream and rows when the step restarts", async () => {
    const { core, timeline, fake } = await open();
    const at = startRetrying(fake, "msg_zz_retry_restart");
    expect([retryNotices(timeline), retryNoticeRows(timeline)]).toEqual([1, 1]);
    fake.emit("session.step.started", { ...at, agent: "build", model: { providerID: "anthropic", id: "claude" }, started: Date.now() });
    expect([retryNotices(timeline), retryNoticeRows(timeline)]).toEqual([0, 0]);
  });

  // The daemon sends a retry only for the sessions a client's demand names, so a chat kept in memory must stay in it.
  test("a closed chat kept in memory stays in the demand and still gets its retry", async () => {
    const { core, host } = await ready();
    const timeline = host.openSession(fixtureIds.idle);
    await until(() => timeline.state() === "ready", "the settled chat");
    timeline.release();
    expect(host.timeline(fixtureIds.idle)).toBe(timeline);
    expect(host.events.demand().sessions).toContain(fixtureIds.idle);
    startRetrying(fixtureTransport(core), "msg_zz_retry_closed", 60_000);
    host.openSession(fixtureIds.idle);
    expect(retryNotices(timeline)).toBe(1);
  });

  test("a retry notice leaves the stream and rows when the user interrupts the waiting retry", async () => {
    const { core, timeline, fake } = await open();
    startRetrying(fake, "msg_zz_retry_interrupt", 60_000);
    expect([retryNotices(timeline), retryNoticeRows(timeline)]).toEqual([1, 1]);
    fake.emit("session.execution.interrupted", { sessionID: fixtureIds.idle });
    expect([retryNotices(timeline), retryNoticeRows(timeline)]).toEqual([0, 0]);
  });
});

describe("timeline sync", () => {
  test("opening a chat reads Loading conversation until its history shows, and nothing when hidden", async () => {
    const { core, host, fake } = await ready();
    fake.latencyMs = 60;
    const timeline = host.openSession(fixtureIds.idle);
    expect(timeline.syncState()).toEqual({ status: "loading" });
    expect(timeline.syncState(false)).toBeNull();
    await until(() => timeline.state() === "ready", "the timeline");
    expect(timeline.syncState()).toBeNull();
  });

  test("a lost stream reads Reconnecting through the catch-up after it; a repair is quiet", async () => {
    const { core, host, fake } = await ready();
    const timeline = host.openSession(fixtureIds.idle);
    await until(() => timeline.state() === "ready", "the timeline");
    fake.frame({ type: "disconnected" });
    expect(timeline.syncState()).toEqual({ status: "reconnecting" });

    fake.latencyMs = 60;
    fake.frame({ type: "reset", reason: "reconnect" });
    expect(timeline.syncState()).toEqual({ status: "reconnecting" });
    await until(() => timeline.syncState() === null, "the catch-up");

    void timeline.load();
    expect(timeline.syncState()).toEqual({ status: "catching_up", ui: "status", quiet: true });
    await until(() => timeline.syncState() === null, "the repair");
  });

  test("a chat this client created never reads Loading conversation", async () => {
    const { core, host, fake } = await ready();
    const directory = host.sessions().find((session) => session.id === fixtureIds.idle)!.location.directory;
    const session = await host.createSession({ directory });
    expect(host.createdSession(session.id)).toBe(true);
    expect(host.createdSession(fixtureIds.idle)).toBe(false);
    fake.latencyMs = 60;
    const timeline = host.openSession(session.id);
    expect(timeline.syncState()).toEqual({ status: "catching_up", ui: "status", quiet: true });
    await until(() => timeline.state() === "ready", "the timeline");
    expect(timeline.syncState()).toBeNull();
  });

  test("a read the connection ends stays loading, and reads again once the host is back", async () => {
    const { core, host, fake } = await ready();
    const link = fixtureLink(core);
    let failed = false;
    fake.addRoute((call) => {
      if (failed || call.method !== "GET" || !/\/session\/[^/]+\/message$/.test(call.path)) return undefined;
      failed = true;
      link.setStatus("offline");
      throw Object.assign(new Error("The daemon connection closed"), { code: "connection_lost" });
    });
    const timeline = host.openSession(fixtureIds.idle);
    await until(() => failed, "the page read");
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect([timeline.state(), timeline.error()]).toEqual(["loading", null]);
    expect(timeline.syncState()).toBeNull();

    link.setStatus("online");
    await until(() => timeline.state() === "ready", "the read once the host is back");
    expect(timeline.error()).toBe(null);
  });

  test("a read a lost stream ended goes again on the stream's accepted resume", async () => {
    const { core, host, fake } = await ready();
    const timeline = host.openSession(fixtureIds.idle);
    await until(() => timeline.state() === "ready", "the timeline");
    fake.frame({ type: "disconnected" });
    let failed = false;
    const stop = fake.addRoute((call) => {
      if (failed || call.method !== "GET" || !/\/session\/[^/]+\/message$/.test(call.path)) return undefined;
      failed = true;
      throw Object.assign(new Error("The host is not connected."), { code: "not_connected" });
    });
    await timeline.load();
    expect([timeline.state(), timeline.error()]).toEqual(["ready", null]);
    stop();
    const reads = fake.calls.filter((call) => /\/session\/[^/]+\/message$/.test(call.path)).length;
    // The resume adds nothing for this session, but the read the connection ended goes again.
    fake.frame({ type: "resumed" });
    await until(() => fake.calls.filter((call) => /\/session\/[^/]+\/message$/.test(call.path)).length > reads, "the read again");
    await until(() => timeline.syncState() === null, "the catch-up");
  });

  test("a stream lost while the app is hidden comes back as a resume: quiet unless slow", async () => {
    const { core, host, fake } = await ready();
    const timeline = host.openSession(fixtureIds.idle);
    await until(() => timeline.state() === "ready", "the timeline");
    const app = { online: true, networkKind: "wifi", wakeCount: 0 };
    core.setAppState({ ...app, lifecycle: "background" });
    expect(host.appVisible()).toBe(false);
    fake.frame({ type: "disconnected" });
    expect(timeline.syncCause()).toBe("resume");
    expect(timeline.syncState()).toEqual({ status: "reconnecting", quiet: true });

    core.setAppState({ ...app, lifecycle: "active" });
    fake.latencyMs = 60;
    fake.frame({ type: "reset", reason: "reconnect" });
    expect(timeline.syncState()).toEqual({ status: "catching_up", ui: "status", quiet: true });
    await until(() => timeline.syncState() === null, "the catch-up");

    // In front, a lost stream reads Reconnecting at once.
    fake.frame({ type: "disconnected" });
    expect(timeline.syncCause()).toBe("reconnect");
    expect(timeline.syncState()).toEqual({ status: "reconnecting" });
  });
});


describe("timeline per-delta work", () => {
  test("a streamed delta leaves messageIDs and inbox signals (and their readers) untouched", async () => {
    const { core, host, fake } = await ready();
    const timeline = host.openSession(fixtureIds.idle);
    await until(() => timeline.state() === "ready", "the timeline");
    const at = { sessionID: fixtureIds.idle, assistantMessageID: "msg_zz_perf" };
    fake.emit("session.step.started", { ...at, agent: "build", model: { providerID: "anthropic", id: "claude" }, started: Date.now() });
    fake.emit("session.text.started", at);
    const ids = timeline.messageIDs();
    const inbox = timeline.inbox();
    let idRuns = 0;
    let inboxRuns = 0;
    const idLength = computed(() => {
      idRuns++;
      return timeline.messageIDs().length;
    });
    const inboxLength = computed(() => {
      inboxRuns++;
      return timeline.inbox().length;
    });
    idLength();
    inboxLength();
    const baseIdRuns = idRuns;
    const baseInboxRuns = inboxRuns;
    for (let i = 0; i < 30; i++) fake.emit("session.text.delta", { ...at, delta: "word " });
    expect(timeline.messageIDs()).toBe(ids);
    expect(timeline.inbox()).toBe(inbox);
    expect(idRuns).toBe(baseIdRuns);
    expect(inboxRuns).toBe(baseInboxRuns);
    expect(timeline.messages().some((message) => message.id === "msg_zz_perf")).toBe(true);
  });

  test("a streamed delta reprojects only the changed suffix, not the whole chat", () => {
    const user = (id: string, created: number): MessageInfo => ({ id, type: "user", text: id, time: { created } }) as MessageInfo;
    const assistant = (id: string, created: number, text: string, completed?: number): MessageInfo =>
      ({
        id,
        type: "assistant",
        agent: "build",
        model: { providerID: "p", id: "m" },
        content: [{ type: "text", text }],
        time: { created, ...(completed !== undefined ? { completed } : {}) },
        finish: "stop",
      }) as unknown as MessageInfo;
    const idle = (id: string, created: number): MessageInfo => ({ id, type: "idle", outcome: "succeeded", time: { created } }) as MessageInfo;
    const messages: MessageInfo[] = [];
    for (let turn = 0; turn < 19; turn++) {
      messages.push(user(`u${turn}`, turn * 10), assistant(`a${turn}`, turn * 10 + 1, `reply ${turn}`, turn * 10 + 2), idle(`i${turn}`, turn * 10 + 3));
    }
    messages.push(user("u19", 190), assistant("a19", 191, "start "));
    const stream = createChatStream("ses_perf_stream");
    const first = stream.update(messages);
    expect(first.items.length).toBeGreaterThan(0);
    const fullBefore = chatStreamWork.fullRebuilds;
    const next = messages.slice();
    next[next.length - 1] = assistant("a19", 191, "start more ");
    const second = stream.update(next);
    expect(chatStreamWork.fullRebuilds).toBe(fullBefore);
    expect(second.items).toBe(first.items);
    expect([...second.items, ...second.head].some((item) => item.kind === "assistant_message" && item.text === "start more ")).toBe(true);
    // A page of older history lands in front: its own messages are projected and the rest keep their rows, with no full rebuild.
    const prepended = [user("u_old", -10), assistant("a_old", -9, "older", -8), idle("i_old", -7), ...next];
    const third = stream.update(prepended);
    expect(chatStreamWork.fullRebuilds).toBe(fullBefore);
    expect([...third.items, ...third.head].some((item) => item.kind === "assistant_message" && item.text === "older")).toBe(true);
    expect(third.items.slice(-second.items.length)).toEqual(second.items);
    // The first message changing is not a page in front: the turns and rows rebuild once.
    const edited = prepended.slice();
    edited[0] = user("u_old_edited", -11);
    stream.update(edited);
    expect(chatStreamWork.fullRebuilds).toBe(fullBefore + 1);
  });
});

describe("older history after a reload", () => {
  const BASE = Date.parse("2026-12-01T00:00:00Z");
  const id = (n: number) => `msg_old_${String(n).padStart(3, "0")}`;
  const range = (from: number, to: number) =>
    Array.from({ length: to - from + 1 }, (_, index) => ({ id: id(from + index), type: "user", text: `Prompt ${from + index}`, time: { created: BASE + (from + index) * 1000 } }) as MessageInfo);
  const ids = (from: number, to: number) => range(from, to).map((message) => message.id);
  const loaded = (timeline: SessionTimeline) => timeline.messages().map((message) => message.id);

  /**
   * A chat of `count` messages with its newest page loaded, paged as OpenCode pages it: a cursor names the
   * message the next page goes on from, and finds nothing once that message is gone.
   */
  async function chat(count: number) {
    const { core, host, fake } = await ready();
    const set = (messages: MessageInfo[]) => fake.timelines.set(fixtureIds.idle, { ...fake.timelines.get(fixtureIds.idle)!, messages });
    set(range(1, count));
    fake.addRoute(async (call, next) => {
      if (call.method !== "GET" || call.path !== `/api/session/${fixtureIds.idle}/message`) return next();
      const desc = [...fake.timelines.get(fixtureIds.idle)!.messages].reverse();
      const cursor = call.query?.cursor as string | undefined;
      const at = cursor ? desc.findIndex((message) => message.id === cursor) : -1;
      const data = cursor && at < 0 ? [] : desc.slice(at + 1, at + 1 + Number(call.query?.limit ?? 20));
      const more = data.length > 0 && data.at(-1) !== desc.at(-1);
      return { status: 200, headers: {}, body: { encoding: "json", data: { data, cursor: more ? { next: data.at(-1)!.id } : {} } } };
    });
    const timeline = host.openSession(fixtureIds.idle);
    await until(() => timeline.state() === "ready", "the chat");
    expect(loaded(timeline)).toEqual(ids(count - 19, count));
    return { core, host, fake, timeline, set };
  }

  test("more new messages than a page leave no hole, and the ones between load again as older history", async () => {
    const { timeline, set } = await chat(60);
    set(range(1, 105));
    await timeline.load();
    expect(loaded(timeline)).toEqual(ids(86, 105));
    await timeline.loadOlder();
    expect(loaded(timeline)).toEqual(ids(66, 105));
    timeline.release();
  });

  test("a reader scrolled up keeps their place: the new messages are read back to the ones they were in", async () => {
    const { timeline, set } = await chat(60);
    timeline.keepReadingFrom(id(45));
    set(range(1, 105));
    await timeline.load();
    // Every message from the reader's range to the newest, in order.
    const after = loaded(timeline);
    expect(after).toEqual(ids(105 - after.length + 1, 105));
    expect(after).toContain(id(41));
    timeline.release();
  });

  test("a rewind elsewhere past everything loaded leaves the older messages reachable", async () => {
    const { timeline, set } = await chat(60);
    set(range(1, 35));
    await timeline.load();
    expect(loaded(timeline)).toEqual(ids(16, 35));
    await timeline.loadOlder();
    expect(loaded(timeline)).toEqual(ids(1, 35));
    timeline.release();
  });
});

describe("a turn the host is not running", () => {
  const SESSION = fixtureIds.idle;
  const open = (fake: FakeTransport) =>
    fake.timelines.set(SESSION, {
      ...fake.timelines.get(SESSION)!,
      messages: [
        { id: "msg_dead_1", type: "user", text: "Run it", time: { created: 1_000 } },
        {
          id: "msg_dead_2", type: "assistant", agent: "build", model: { providerID: "anthropic", id: "claude" }, time: { created: 2_000 },
          content: [{ type: "tool", id: "call_dead", name: "shell", time: { created: 2_500 }, state: { status: "running", input: { command: "sleep 100" }, structured: {}, content: [] } }],
        } as unknown as MessageInfo,
      ],
    });
  const toolStatus = (timeline: SessionTimeline) => timeline.rows().flatMap((row) => (row.kind === "tool_call" ? [row.props.status] : []));

  test("reads as ended once the host has synced without it in session.active, and not before", async () => {
    const { host, fake, core } = await ready();
    open(fake);
    const timeline = host.openSession(SESSION);
    await until(() => timeline.state() === "ready", "the chat");
    // The history has no closing record, as after a crash of OpenCode.
    expect(timeline.stream().running).toBe(false);
    expect(toolStatus(timeline)).toEqual(["canceled"]);

    // Away, the status is unknown; back, it is unknown until the host is read again.
    const link = fixtureLink(core);
    link.setStatus("offline");
    expect(timeline.stream().running).toBe(true);
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    fake.addRoute(async (call, next) => {
      if (call.path === "/api/session/active") await gate;
      return next();
    });
    link.setStatus("online");
    expect(timeline.stream().running).toBe(true);
    release();
    await until(() => !timeline.stream().running, "the chat ending after the host synced");

    // A run that starts is running.
    fake.emit("session.execution.started", { sessionID: SESSION });
    await until(() => timeline.stream().running, "the run");
    timeline.release();
  });

  const asked = (state: string) => ({
    type: "synthetic", delivery: "steer",
    payload: { text: "The child asks something.", metadata: { source: "subagent", state, childID: "ses_child", hostID: "host" } },
  });

  test("a subagent's question notice wakes the chat into a turn once delivered, not while it waits in the inbox", async () => {
    const { host, fake } = await ready();
    const timeline = host.openSession(SESSION);
    await until(() => timeline.state() === "ready", "the chat");
    timeline.apply({ type: "session.inbox.enqueued", created: Date.now(), data: { sessionID: SESSION, inboxID: "msg_notice", item: asked("question-required") } } as never);
    // Left in the inbox (a stopped parent): no turn.
    expect(timeline.stream().running).toBe(false);
    fake.emit("session.execution.started", { sessionID: SESSION });
    timeline.apply({ type: "session.inbox.delivered", created: Date.now(), data: { sessionID: SESSION, inboxID: "msg_notice" } } as never);
    await until(() => host.sessionStatus(SESSION)?.type === "busy", "the run");
    expect(timeline.stream().running).toBe(true);
    expect(timeline.stream().turnId).toBe("msg_notice");
    timeline.release();
  });

  /** An event the host alone hears, as if the chat's own copy never reached it. */
  const heard = (host: HostStore, type: string, data: object = {}) =>
    host.handleEvent({ id: `evt_${type}`, type, created: Date.now(), data: { sessionID: SESSION, ...data } } as never);

  test("a normal end never draws the turn as interrupted before its own record lands", async () => {
    const { host, fake } = await ready();
    // Subscribed after the host and before the chat, so it reads the chat between the two, as a view does.
    let chat: SessionTimeline | undefined;
    const between: boolean[] = [];
    host.events.subscribe((frame) => {
      if (frame.type === "event" && chat?.state() === "ready") between.push(chat.stream().running);
    });
    const timeline = host.openSession(SESSION);
    chat = timeline;
    await until(() => timeline.state() === "ready", "the chat");
    // Every history the chat is projected from, so a record added for a moment shows too.
    const added: string[] = [];
    const view = timeline as unknown as { closeTurn(state: unknown, messages: readonly MessageInfo[]): readonly MessageInfo[] };
    const closeTurn = view.closeTurn.bind(timeline);
    view.closeTurn = (state, messages) => {
      const out = closeTurn(state, messages);
      for (const message of out) if (message.type === "idle" && (message.id.endsWith(":ended") || message.outcome === "interrupted")) added.push(message.id);
      return out;
    };
    const send = (type: string, data: object = {}) => {
      fake.emit(type, { sessionID: SESSION, ...data });
      timeline.stream();
    };
    const turn = (inboxID: string, order: readonly ("session.execution.started" | "session.inbox.delivered")[]) => {
      send("session.inbox.enqueued", { inboxID, item: { type: "user", delivery: "steer", payload: { text: "Run it" } } });
      for (const type of order) send(type, type === "session.inbox.delivered" ? { inboxID } : {});
      const reply = { assistantMessageID: `${inboxID}_reply` };
      send("session.step.started", { ...reply, agent: "build", model: { providerID: "anthropic", id: "claude" }, started: Date.now() });
      send("session.step.ended", { ...reply, finish: "stop", cost: 0, tokens: { input: 1, output: 1 } });
      between.length = 0;
      send("session.execution.succeeded");
    };

    // OpenCode's order.
    turn("msg_turn_1", ["session.execution.started", "session.inbox.delivered"]);
    // Still running between the host hearing the end and the chat applying its record.
    expect(between).toEqual([true]);
    expect(timeline.stream().running).toBe(false);
    // A delivery that lands before the start, after an end the stream reported.
    turn("msg_turn_2", ["session.inbox.delivered", "session.execution.started"]);
    expect(between).toEqual([true]);
    expect(timeline.stream().running).toBe(false);
    expect(added).toEqual([]);
    timeline.release();
  });

  test("an end whose record never reaches the chat is closed by the next read of session.active", async () => {
    const { host, fake } = await ready();
    open(fake);
    const timeline = host.openSession(SESSION);
    await until(() => timeline.state() === "ready", "the chat");
    heard(host, "session.execution.started");
    expect(timeline.stream().running).toBe(true);
    heard(host, "session.execution.succeeded");
    expect(timeline.stream().running).toBe(true);
    await host.sync();
    expect(timeline.stream().running).toBe(false);
    expect(toolStatus(timeline)).toEqual(["canceled"]);
    timeline.release();
  });

  test("a turn a shutdown cut reads as ended in a chat opened after the event", async () => {
    const { host, fake } = await ready();
    open(fake);
    heard(host, "session.execution.started");
    heard(host, "session.execution.interrupted", { reason: "shutdown" });
    const timeline = host.openSession(SESSION);
    await until(() => timeline.state() === "ready", "the chat");
    expect(timeline.stream().running).toBe(false);
    expect(toolStatus(timeline)).toEqual(["canceled"]);
    timeline.release();
  });

  test("a prompt just sent stays working until the host says it started", async () => {
    const { host, fake } = await ready();
    const timeline = host.openSession(SESSION);
    await until(() => timeline.state() === "ready", "the chat");
    expect(timeline.stream().running).toBe(false);
    timeline.apply({ type: "session.inbox.enqueued", created: Date.now(), data: { sessionID: SESSION, inboxID: "msg_dead_new", item: { type: "user", delivery: "steer", payload: { text: "Again" } } } } as never);
    expect(timeline.stream().running).toBe(true);
    timeline.release();
  });
});

describe("a message from another chat, queued", () => {
  test("stays out of the transcript until it is delivered", async () => {
    const { host, fake } = await ready();
    const timeline = host.openSession(fixtureIds.idle);
    await until(() => timeline.state() === "ready", "the chat");
    const shown = () => timeline.rows().filter((row) => row.kind === "peer_message").length;
    fake.emit("session.inbox.enqueued", {
      sessionID: fixtureIds.idle,
      inboxID: "msg_peer_queued",
      item: {
        type: "synthetic",
        delivery: "queue",
        payload: { text: "The migration is merged.", description: "Migration", metadata: { source: "opencode-improved.peer", fromSessionID: "ses_other", preview: "The migration is merged." } },
      },
    });
    await until(() => timeline.inbox().length === 1, "the queued message");
    expect(shown()).toBe(0);
    expect(timeline.messageIDs()).not.toContain("msg_peer_queued");
    fake.emit("session.inbox.delivered", { sessionID: fixtureIds.idle, inboxID: "msg_peer_queued" });
    await until(() => shown() === 1, "the delivery");
    timeline.release();
  });
});

describe("stored media (media_blob)", () => {
  const prompt = (timeline: { messages: readonly MessageInfo[] }) => timeline.messages.find((message) => message.type === "user")!;
  /** The idle chat's first prompt given `files`, as the host lists it now. */
  function holds(fake: FakeTransport, files: unknown[]) {
    const timeline = fake.timelines.get(fixtureIds.idle)!;
    const id = prompt(timeline).id;
    fake.timelines.set(fixtureIds.idle, { ...timeline, messages: timeline.messages.map((message) => (message.id === id ? ({ ...message, files } as MessageInfo) : message)) });
    return id;
  }
  const source = { type: "inline" as const };

  test("message reads ask for media refs and inbox reads don't; a stored attachment's row names it and its size", async () => {
    const { host, fake } = await ready();
    const id = holds(fake, [
      { uri: `media:${"1".repeat(64)}`, bytes: 6, mime: "image/png", name: "shot.png", source },
      { uri: `media:${"2".repeat(64)}`, bytes: 1234, mime: "application/pdf", name: "report.pdf", source },
    ]);
    const timeline = host.openSession(fixtureIds.idle);
    await until(() => timeline.state() === "ready", "the chat");
    const read = (path: string) => fake.calls.find((call) => call.method === "GET" && call.path === `/api/session/${fixtureIds.idle}${path}`)!;
    expect(read("/message").headers).toEqual({ "x-opencode-capabilities": "experimental-media-uri" });
    expect(read("/inbox").headers).toBeUndefined();
    const row = timeline.rows().find((item) => item.kind === "user_message" && item.messageID === id) as Extract<ChatRow, { kind: "user_message" }>;
    expect(row.props.images).toEqual([{ uri: `media:${"1".repeat(64)}`, name: "shot.png", mime: "image/png" }]);
    expect(row.props.attachments).toEqual([{ type: "uploaded_file", fileName: "report.pdf", mimeType: "application/pdf", size: 1234 }]);
    timeline.release();
  });

  test("bytes the chat already holds are not read again once a re-read names them", async () => {
    const { host, fake } = await ready();
    holds(fake, [{ data: "c3RvcmVk", mime: "image/png", name: "shot.png", source }]);
    const timeline = host.openSession(fixtureIds.idle);
    await until(() => timeline.state() === "ready", "the chat");
    const hash = "3".repeat(64);
    holds(fake, [{ uri: `media:${hash}`, bytes: 6, mime: "image/png", name: "shot.png", source }]);
    await timeline.load();
    expect((prompt({ messages: timeline.messages() }) as { files?: Array<{ uri?: string }> }).files?.[0]?.uri).toBe(`media:${hash}`);
    expect(await loadStoredOriginal(host.api, `media:${hash}`, "image/png")).toEqual({ type: "uri", uri: "data:image/png;base64,c3RvcmVk" });
    expect(fake.calls.filter((call) => call.path === `/api/experimental/media/${hash}`)).toEqual([]);
    timeline.release();
  });
});
