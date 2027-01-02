// Event application (the timeline reducer), paging merges and timeline row derivation.
import { describe, expect, test } from "nsh/test";
import type { AssistantMessage, MessageInfo, OpenCodeEvent } from "../types";
import type { AgentToolCallData, StreamItem } from "./chat-types";
import {
  EMPTY_TIMELINE,
  applySessionEvent,
  eventSessionID,
  hasOpenTools,
  messageIDFromEvent,
  prependOlder,
  replaceLatest,
  type TimelineState,
} from "./reducer";
import { createChatStream, projectChatRows } from "./rows";
import { delegatedCallInterrupted } from "./tool-detail";
import { formatTimeOfDay } from "../time";
import { buildFixture, fixtureIds } from "../fixtures/data";
import { testSession } from "../fixtures/test-helpers";

const S = "ses_test";
let seq = 0;
function ev(type: string, data: Record<string, unknown>, created = 1000 + ++seq): OpenCodeEvent {
  return { id: `evt_${String(seq).padStart(6, "0")}`, type, data: { sessionID: S, ...data }, created };
}
function run(state: TimelineState, events: OpenCodeEvent[]) {
  return events.reduce((current, event) => applySessionEvent(current, event, S), state);
}
const assistant = (state: TimelineState) => state.messages.find((m): m is AssistantMessage => m.type === "assistant")!;

describe("applySessionEvent", () => {
  const A = "msg_000000000001assistant0001";
  const turn = [
    ev("session.execution.started", {}),
    ev("session.step.started", { assistantMessageID: A, agent: "build", model: { providerID: "p", id: "m" }, started: 1500 }),
    ev("session.reasoning.started", { assistantMessageID: A }),
    ev("session.reasoning.delta", { assistantMessageID: A, delta: "Think" }),
    ev("session.reasoning.delta", { assistantMessageID: A, delta: "ing" }),
    ev("session.reasoning.ended", { assistantMessageID: A, text: "Thinking." }),
    ev("session.tool.input.started", { assistantMessageID: A, id: "call_1", name: "shell" }),
    ev("session.tool.input.delta", { assistantMessageID: A, id: "call_1", delta: '{"command":' }),
    ev("session.tool.input.delta", { assistantMessageID: A, id: "call_1", delta: '"ls"}' }),
    ev("session.tool.called", { assistantMessageID: A, id: "call_1", input: { command: "ls" }, executed: true }),
    ev("session.tool.progress", { assistantMessageID: A, id: "call_1", metadata: { output: "a" } }),
    ev("session.tool.success", { assistantMessageID: A, id: "call_1", content: [{ type: "text", text: "a\nb" }], metadata: { exit: 0 } }),
    ev("session.text.started", { assistantMessageID: A }),
    ev("session.text.delta", { assistantMessageID: A, delta: "Hel" }),
    ev("session.text.delta", { assistantMessageID: A, delta: "lo" }),
    ev("session.text.ended", { assistantMessageID: A, text: "Hello." }),
    ev("session.step.ended", { assistantMessageID: A, finish: "stop", cost: 0.1, tokens: { input: 1, output: 2 } }),
    ev("session.execution.succeeded", {}),
  ];

  test("folds a streamed turn into one assistant message and an idle record", () => {
    const state = run(EMPTY_TIMELINE, turn);
    expect(state.messages.map((m) => m.type)).toEqual(["assistant", "idle"]);
    const message = assistant(state);
    expect(message.id).toBe(A);
    expect(message.content.map((part) => part.type)).toEqual(["reasoning", "tool", "text"]);
    expect(message.content[0]).toMatchObject({ type: "reasoning", text: "Thinking." });
    expect(message.content[1]).toMatchObject({
      type: "tool",
      id: "call_1",
      name: "shell",
      state: { status: "completed", input: { command: "ls" }, metadata: { exit: 0 } },
    });
    expect(message.content[2]).toEqual({ type: "text", text: "Hello." });
    expect(message.finish).toBe("stop");
    expect(state.messages[1]).toMatchObject({ type: "idle", outcome: "succeeded" });
    expect(state.messages[1]!.id).toBe(messageIDFromEvent(turn.at(-1)!.id));
  });

  test("shows deltas mid-stream and an open tool until it settles", () => {
    const partial = run(EMPTY_TIMELINE, turn.slice(0, 9));
    const tool = assistant(partial).content[1]!;
    expect(tool).toMatchObject({ type: "tool", state: { status: "streaming", input: '{"command":"ls"}' } });
    expect(assistant(partial).content[0]).toMatchObject({ text: "Thinking." });
    expect(hasOpenTools(partial.messages)).toBe(true);
    const texting = run(EMPTY_TIMELINE, turn.slice(0, 15));
    expect(assistant(texting).content[2]).toEqual({ type: "text", text: "Hello" });
    expect(hasOpenTools(texting.messages)).toBe(false);
  });

  test("ignores other sessions' events and unknown events, returning the same state", () => {
    const state = run(EMPTY_TIMELINE, turn);
    const other = { ...ev("session.text.delta", { assistantMessageID: A, delta: "x" }), data: { sessionID: "ses_other", assistantMessageID: A, delta: "x" } };
    expect(applySessionEvent(state, other, S)).toBe(state);
    expect(applySessionEvent(state, ev("session.something.new", {}), S)).toBe(state);
  });

  test("keeps unchanged messages' identity (structural sharing)", () => {
    const before = run(EMPTY_TIMELINE, turn);
    const B = "msg_000000000002assistant0002";
    const after = run(before, [
      ev("session.step.started", { assistantMessageID: B, agent: "build", model: { providerID: "p", id: "m" }, started: 3000 }),
      ev("session.text.started", { assistantMessageID: B }),
      ev("session.text.delta", { assistantMessageID: B, delta: "x" }),
    ]);
    expect(after.messages[0]).toBe(before.messages[0]);
    expect(after.messages[1]).toBe(before.messages[1]);
    const next = applySessionEvent(after, ev("session.text.delta", { assistantMessageID: B, delta: "y" }), S);
    expect(next.messages[0]).toBe(before.messages[0]);
    expect(next.messages[2]).not.toBe(after.messages[2]);
  });

  test("records a failed tool and a failed execution with its error", () => {
    const error = { type: "provider.overloaded", message: "Overloaded" };
    const state = run(EMPTY_TIMELINE, [
      ev("session.step.started", { assistantMessageID: A, agent: "build", model: { providerID: "p", id: "m" }, started: 1 }),
      ev("session.tool.input.started", { assistantMessageID: A, id: "call_x", name: "read" }),
      ev("session.tool.called", { assistantMessageID: A, id: "call_x", input: { path: "x" } }),
      ev("session.tool.failed", { assistantMessageID: A, id: "call_x", error: { type: "tool.execution", message: "nope" } }),
      ev("session.step.failed", { assistantMessageID: A, error }),
      ev("session.execution.failed", { error }),
    ]);
    expect(assistant(state).content[0]).toMatchObject({ state: { status: "error", input: { path: "x" }, error: { message: "nope" } } });
    expect(assistant(state)).toMatchObject({ finish: "error", error });
    expect(state.messages[1]).toMatchObject({ type: "idle", outcome: "failed", error });
  });

  test("an interrupt by shutdown adds no idle record", () => {
    const state = run(EMPTY_TIMELINE, [ev("session.execution.interrupted", { reason: "shutdown" })]);
    expect(state.messages).toHaveLength(0);
    const user = run(EMPTY_TIMELINE, [ev("session.execution.interrupted", { reason: "user" })]);
    expect(user.messages[0]).toMatchObject({ type: "idle", outcome: "interrupted" });
  });

  test("schedules a retry on the assistant and clears it when the execution ends", () => {
    const started = run(EMPTY_TIMELINE, turn.slice(0, 2));
    const retrying = applySessionEvent(started, ev("session.retry.scheduled", { assistantMessageID: A, attempt: 2, at: 9999, error: { type: "rate", message: "slow down" } }), S);
    expect(assistant(retrying).retry).toEqual({ attempt: 2, at: 9999, error: { type: "rate", message: "slow down" } });
    const ended = applySessionEvent(retrying, ev("session.execution.succeeded", {}), S);
    expect(assistant(ended).retry).toBeUndefined();
  });

  test("queues an inbox prompt, then moves it to the end once delivered", () => {
    const first = run(EMPTY_TIMELINE, turn.slice(0, 3));
    const queued = applySessionEvent(
      first,
      ev("session.inbox.enqueued", { inboxID: "msg_zzzzqueued", item: { type: "user", delivery: "queue", payload: { text: "Next" } } }),
      S,
    );
    expect(queued.pending.map((item) => item.id)).toEqual(["msg_zzzzqueued"]);
    expect(queued.messages.at(-1)).toMatchObject({ id: "msg_zzzzqueued", type: "user", text: "Next" });
    const later = run(queued, turn.slice(3, 18));
    const delivered = applySessionEvent(later, ev("session.inbox.delivered", { inboxID: "msg_zzzzqueued" }), S);
    expect(delivered.pending).toHaveLength(0);
    expect(delivered.messages.at(-1)!.id).toBe("msg_zzzzqueued");
    const cancelled = applySessionEvent(queued, ev("session.inbox.cancelled", { inboxID: "msg_zzzzqueued" }), S);
    expect(cancelled.pending).toHaveLength(0);
    expect(cancelled.messages.some((m) => m.id === "msg_zzzzqueued")).toBe(false);
  });

  test("streams a compaction summary", () => {
    const state = run(EMPTY_TIMELINE, [
      ev("session.compaction.started", { reason: "auto" }),
      ev("session.compaction.delta", { text: "Sum" }),
      ev("session.compaction.delta", { text: "mary" }),
    ]);
    expect(state.messages[0]).toMatchObject({ type: "compaction", status: "running", summary: "Summary" });
    const done = applySessionEvent(state, ev("session.compaction.ended", { reason: "auto", text: "Summary." }), S);
    expect(done.messages).toHaveLength(1);
    expect(done.messages[0]).toMatchObject({ type: "compaction", status: "completed", summary: "Summary." });
  });

  test("updates session info: rename, archive, unarchive, agent and model switches", () => {
    const base: TimelineState = { ...EMPTY_TIMELINE, info: testSession(S, { agent: "build" }) };
    const renamed = applySessionEvent(base, ev("session.renamed", { title: "New title" }), S);
    expect(renamed.info?.title).toBe("New title");
    const archived = applySessionEvent(renamed, ev("session.archived", {}, 5000), S);
    expect(archived.info?.time.archived).toBe(5000);
    expect(applySessionEvent(archived, ev("session.unarchived", {}), S).info?.time.archived).toBeUndefined();
    const switched = applySessionEvent(base, ev("session.agent.selected", { agent: "plan" }), S);
    expect(switched.info?.agent).toBe("plan");
    expect(switched.messages[0]).toMatchObject({ type: "agent-switched", agent: "plan", previous: "build" });
  });

  // OpenCode 2.5.1 (#68219): the client reducer never cuts on
  // session.revert.committed. Its pending filter still compares IDs (item.id < to), and queued
  // prompts keep admission IDs that do not sort in transcript order; the timeline re-reads the
  // head page and the inbox instead (session-timeline scheduleResync), which settle both.
  test("a committed revert applies nothing locally; messages, pending and the stage wait for the re-read", () => {
    const state: TimelineState = {
      ...EMPTY_TIMELINE,
      info: testSession(S, { revert: { messageID: "msg_3" } }),
      messages: ["msg_1", "msg_2", "msg_4", "msg_3", "msg_5"].map((id) => ({ id, type: "user", text: id, time: { created: 1 } }) as MessageInfo),
      pending: [{ id: "msg_6", sessionID: S, type: "user", delivery: "queue", time: { created: 1 }, payload: { text: "Later" } } as never],
    };
    const reverted = applySessionEvent(state, ev("session.revert.committed", { to: "msg_3" }), S);
    expect(reverted.messages.map((m) => m.id)).toEqual(["msg_1", "msg_2", "msg_4", "msg_3", "msg_5"]);
    expect(reverted.pending.map((item) => item.id)).toEqual(["msg_6"]);
    // The stage stays set until the timeline's re-read lands, so the staged notice and the
    // not-yet-removed messages are never observed inconsistently (replica swap).
    expect(reverted.info?.revert).toEqual({ messageID: "msg_3" });
    expect(reverted).toBe(state);
  });

  test("each edit lands on the part, message or row its event names, and a closed call merges what the host adds", () => {
    const step = (id: string) => ev("session.step.started", { assistantMessageID: id, agent: "build", model: { providerID: "p", id: "m" }, started: 1 });
    const B = "msg_000000000002assistant0002";
    const state = run(EMPTY_TIMELINE, [
      step(A),
      // The later thought ends first: the delta still reaches the open one.
      ev("session.reasoning.started", { assistantMessageID: A }),
      ev("session.reasoning.started", { assistantMessageID: A }),
      ev("session.reasoning.ended", { assistantMessageID: A, text: "Second." }),
      ev("session.reasoning.delta", { assistantMessageID: A, delta: "First" }),
      ev("session.tool.input.started", { assistantMessageID: A, id: "call_1", name: "shell" }),
      ev("session.tool.input.started", { assistantMessageID: A, id: "call_2", name: "read" }),
      ev("session.tool.called", { assistantMessageID: A, id: "call_1", input: { n: 1 }, native: { a: 1 } }),
      ev("session.tool.called", { assistantMessageID: A, id: "call_2", input: { n: 2 }, executed: true }),
      ev("session.tool.progress", { assistantMessageID: A, id: "call_1", metadata: { output: "one" } }),
      ev("session.tool.success", { assistantMessageID: A, id: "call_1", metadata: {}, native: { b: 2 } }),
      ev("session.tool.failed", { assistantMessageID: A, id: "call_2", error: "boom", metadata: {} }),
      step(B),
      ev("session.text.started", { assistantMessageID: B }),
      ev("session.step.first-token", { assistantMessageID: A }, 7),
      ev("session.shell.started", { shell: { id: "sh_1", command: "a", status: "running" } }),
      ev("session.shell.started", { shell: { id: "sh_2", command: "b", status: "running" } }),
      ev("session.shell.ended", { shell: { id: "sh_1", status: "exited", exit: 0 }, output: "done" }),
      ev("session.compaction.started", { reason: "auto" }),
      ev("session.compaction.ended", { text: "S" }),
      ev("session.compaction.started", { reason: "manual" }),
      ev("session.compaction.delta", { text: "sum" }),
    ]);
    const [a, b] = state.messages.filter((m): m is AssistantMessage => m.type === "assistant");
    expect(a!.content.map((part) => ("text" in part ? part.text : part.type === "tool" ? part.id : ""))).toEqual(["First", "Second.", "call_1", "call_2"]);
    expect(a!.content[2]).toMatchObject({ state: { status: "completed", metadata: {} }, executed: false, native: { a: 1, b: 2 } });
    expect(a!.content[3]).toMatchObject({ state: { status: "error", error: "boom", input: { n: 2 } }, executed: true });
    expect([a!.time.firstToken, b!.time.firstToken, b!.content]).toEqual([7, undefined, [{ type: "text", text: "" }]]);
    const shells = state.messages.filter((m) => m.type === "shell");
    expect(shells.map((m) => [m.shellID, m.status, m.output])).toEqual([["sh_1", "exited", "done"], ["sh_2", "running", undefined]]);
    const compactions = state.messages.filter((m) => m.type === "compaction");
    expect(compactions.map((m) => [m.status, "summary" in m ? m.summary : null])).toEqual([["completed", "S"], ["running", "sum"]]);
  });

  test("names the session of an event from data.sessionID or data.form", () => {
    expect(eventSessionID({ id: "e", type: "form.created", data: { form: { sessionID: "ses_f" } } })).toBe("ses_f");
    expect(eventSessionID({ id: "e", type: "permission.replied", data: { sessionID: "ses_p" } })).toBe("ses_p");
    expect(eventSessionID({ id: "e", type: "project.updated", data: {} })).toBeUndefined();
  });
});

describe("paging merges", () => {
  const msg = (id: string, text = id) => ({ id, type: "user", text, time: { created: 1 } }) as MessageInfo;

  test("replaceLatest keeps older loaded messages and unchanged identities", () => {
    const current = [msg("msg_1"), msg("msg_2"), msg("msg_3")];
    const next = replaceLatest(current, [msg("msg_2"), msg("msg_3", "edited"), msg("msg_4")]);
    expect(next.map((m) => m.id)).toEqual(["msg_1", "msg_2", "msg_3", "msg_4"]);
    expect(next[0]).toBe(current[0]);
    expect(next[1]).toBe(current[1]);
    expect(next[2]).not.toBe(current[2]);
    expect(replaceLatest(current, [msg("msg_2"), msg("msg_3")])).toBe(current);
  });

  test("replaceLatest, when the page starts at a message not loaded, keeps what was created before it whatever its id sorts like", () => {
    // Automation prompts are msg_aut_* and queued prompts keep admission IDs: IDs do not sort in transcript order.
    const at = (id: string, created: number) => ({ id, type: "user", text: id, time: { created } }) as MessageInfo;
    const current = [at("msg_100", 100), at("msg_aut_1", 200), at("msg_300", 300)];
    expect(replaceLatest(current, [at("msg_250", 250), at("msg_300", 300), at("msg_500", 500)]).map((m) => m.id)).toEqual([
      "msg_100",
      "msg_aut_1",
      "msg_250",
      "msg_300",
      "msg_500",
    ]);
    // A loaded message created after the page's first one, and not in the page, is gone (a revert or a delete), however its id sorts.
    expect(replaceLatest([at("msg_100", 100), at("msg_600", 600), at("msg_050", 700)], [at("msg_500", 500), at("msg_600", 600)]).map((m) => m.id)).toEqual(["msg_100", "msg_500", "msg_600"]);
  });

  test("replaceLatest keeps nothing older than a page that shares no message with what is loaded", () => {
    // More arrived than the page holds: the ones between are unknown, and load again as older history.
    expect(replaceLatest([msg("msg_1"), msg("msg_2")], [msg("msg_8"), msg("msg_9")]).map((m) => m.id)).toEqual(["msg_8", "msg_9"]);
  });

  test("prependOlder puts an older page first and skips duplicates", () => {
    const current = [msg("msg_3"), msg("msg_4")];
    expect(prependOlder(current, [msg("msg_1"), msg("msg_2"), msg("msg_3")]).map((m) => m.id)).toEqual([
      "msg_1",
      "msg_2",
      "msg_3",
      "msg_4",
    ]);
    expect(prependOlder(current, [msg("msg_3")])).toBe(current);
  });
});

describe("timeline rows", () => {
  const fixture = buildFixture(1_765_000_000_000);
  const messages = fixture.messages[fixtureIds.longTimeline]!;

  test("the fixture timeline projects every row kind", () => {
    const kinds = new Set(projectChatRows(messages).map((row) => row.kind));
    for (const kind of ["user_message", "assistant_message", "thought", "tool_call", "todo_list", "compaction", "notification"])
      if (!kinds.has(kind as never)) throw new Error(`missing row kind ${kind}; got ${[...kinds].join(", ")}`);
  });

  test("tool rows carry details for edits, shells, searches and reads", () => {
    const tools = projectChatRows(messages).flatMap((row) => (row.kind === "tool_call" ? [row.props] : []));
    // Row ids are namespaced by message: "<messageID>:tool:<callID>".
    const tool = (id: string) => tools.find((entry) => entry.itemId.endsWith(`:tool:${id}`));
    expect(tool("call_fx_edit")?.detail?.type).toBe("edit");
    expect(tool("call_fx_shell_ok")?.detail?.type).toBe("shell");
    expect(tool("call_fx_read")?.detail?.type).toBe("read");
    expect(tool("call_fx_grep")?.detail?.type).toBe("search");
    expect(tool("call_fx_subagent")?.detail?.type).toBe("sub_agent");
    expect(tool("call_fx_shell_fail")?.status).toBe("failed");
    expect(tool("call_fx_tool_error")?.status).toBe("failed");
    expect(tool("call_fx_shell_abort")?.status).toBe("canceled");
    expect(tool("call_fx_running")?.status).toBe("running");
  });

  test("user rows carry image previews and file attachments", () => {
    const users = projectChatRows(messages).flatMap((row) => (row.kind === "user_message" ? [row.props] : []));
    const withFiles = users.find((props) => props.message.startsWith("Try again"))!;
    expect(withFiles.images?.length).toBe(1);
    expect(withFiles.attachments?.length).toBeGreaterThan(0);
  });

  test("a row cache reuses unchanged messages' rows", () => {
    const cache = new WeakMap();
    const first = projectChatRows(messages, cache);
    const second = projectChatRows(messages, cache);
    expect(second[0]).toBe(first[0]);
    expect(second.at(-1)).toBe(first.at(-1));
  });

  test("the chat stream reads the open last turn as running and keeps history identity", () => {
    const stream = createChatStream(fixtureIds.longTimeline);
    const snapshot = stream.update(messages);
    expect(snapshot.running).toBe(true);
    expect(snapshot.head.length).toBeGreaterThan(0);
    expect(snapshot.items.length).toBeGreaterThan(10);
    expect(stream.update(messages)).toBe(snapshot);
    const last = messages.at(-1) as AssistantMessage;
    const grown = [...messages.slice(0, -1), { ...last, content: [...last.content, { type: "text" as const, text: "more" }] }];
    const next = stream.update(grown);
    expect(next.items).toBe(snapshot.items);
    expect(next.head).not.toBe(snapshot.head);
  });

  test("a finished timeline is not running", () => {
    const stream = createChatStream(fixtureIds.readyToReview);
    expect(stream.update(fixture.messages[fixtureIds.readyToReview]!).running).toBe(false);
  });
});

// A running turn is one assistant message that is a new object for every event, so its parts are the only thing that can
// tell the rows apart: a call an event did not touch must come back as the same item (an open group's rows do no work for
// it), and a call it did touch must come back changed.
describe("a running turn's stream items", () => {
  const A = "msg_000000000001assistant0001";
  const at = { assistantMessageID: A };
  const tool = (id: string, command: string) => [
    ev("session.tool.input.started", { ...at, id, name: "shell" }),
    ev("session.tool.called", { ...at, id, input: { command }, executed: true }),
  ];
  const done = (id: string, text: string) => ev("session.tool.success", { ...at, id, content: [{ type: "text", text }], metadata: { exit: 0 } });
  const begin = [
    ev("session.execution.started", {}),
    ev("session.step.started", { ...at, agent: "build", model: { providerID: "p", id: "m" }, started: 1500 }),
    ev("session.reasoning.started", at),
    ev("session.reasoning.delta", { ...at, delta: "Look first." }),
    ev("session.reasoning.ended", { ...at, text: "Look first." }),
    ...tool("call_1", "ls"),
    done("call_1", "a"),
    ...tool("call_2", "cat a"),
  ];
  const reader = () => {
    const stream = createChatStream(S);
    return (state: TimelineState) => {
      const snapshot = stream.update(state.messages);
      return new Map([...snapshot.items, ...snapshot.head].map((item) => [item.id.slice(A.length + 1), item]));
    };
  };
  const data = (item: StreamItem | undefined) => (item as Extract<StreamItem, { kind: "tool_call" }>).payload.data as AgentToolCallData;

  test("an event keeps the items of the parts it did not touch", () => {
    const read = reader();
    const state = run(EMPTY_TIMELINE, begin);
    const before = read(state);
    expect([...before.keys()]).toEqual(["reasoning:0", "tool:call_1", "tool:call_2"]);
    // The running call gains output: it changes, the others do not.
    const progress = run(state, [ev("session.tool.progress", { ...at, id: "call_2", metadata: { output: "line" } })]);
    const progressed = read(progress);
    expect(progressed.get("reasoning:0")).toBe(before.get("reasoning:0"));
    expect(progressed.get("tool:call_1")).toBe(before.get("tool:call_1"));
    expect(progressed.get("tool:call_2")).not.toBe(before.get("tool:call_2"));
    expect(data(progressed.get("tool:call_2")).metadata).toMatchObject({ output: "line" });
    // It finishes: its status and output change, the others still do not.
    const finished = read(run(progress, [done("call_2", "contents")]));
    expect(finished.get("tool:call_2")).not.toBe(progressed.get("tool:call_2"));
    expect(data(finished.get("tool:call_2"))).toMatchObject({ status: "completed", detail: { output: "contents" } });
    expect(finished.get("reasoning:0")).toBe(before.get("reasoning:0"));
    expect(finished.get("tool:call_1")).toBe(before.get("tool:call_1"));
  });

  test("a new part leaves every earlier item as it was", () => {
    const read = reader();
    const state = run(EMPTY_TIMELINE, [...begin, done("call_2", "b")]);
    const before = read(state);
    const next = read(run(state, [...tool("call_3", "cat b"), ev("session.text.started", at), ev("session.text.delta", { ...at, delta: "Done" })]));
    for (const key of before.keys()) expect(next.get(key)).toBe(before.get(key));
    expect([...next.keys()]).toEqual([...before.keys(), "tool:call_3", "text:0"]);
  });

  test("a streaming thought changes with its words, and once a later part follows it reads as ready", () => {
    const read = reader();
    const thinking = run(EMPTY_TIMELINE, begin.slice(0, 4));
    const first = read(thinking);
    expect(first.get("reasoning:0")).toMatchObject({ kind: "thought", text: "Look first.", status: "loading" });
    const more = run(thinking, [ev("session.reasoning.delta", { ...at, delta: " Then act." })]);
    const second = read(more);
    expect(second.get("reasoning:0")).not.toBe(first.get("reasoning:0"));
    expect(second.get("reasoning:0")).toMatchObject({ text: "Look first. Then act.", status: "loading" });
    // Its own part did not change, but the row after it did: it is no longer the one being written.
    const acted = read(run(more, tool("call_1", "ls")));
    expect(acted.get("reasoning:0")).not.toBe(second.get("reasoning:0"));
    expect(acted.get("reasoning:0")).toMatchObject({ text: "Look first. Then act.", status: "ready" });
  });

  test("the end of the execution settles the calls still open, and no call keeps a status it no longer has", () => {
    // Each case is its own turn and reader: a part has one cached row, the last one read.
    const after = (change: (state: TimelineState) => TimelineState) => {
      const read = reader();
      const state = run(EMPTY_TIMELINE, begin);
      expect(data(read(state).get("tool:call_2")).status).toBe("running");
      return read(change(state));
    };
    const error = { type: "provider.overloaded", message: "Overloaded" };
    // The step fails while the execution is still open: only the failure differs, and the call shows it.
    const stepFailed = after((state) => run(state, [ev("session.step.failed", { ...at, error })]));
    expect(data(stepFailed.get("tool:call_2"))).toMatchObject({ status: "failed", error });
    expect(data(stepFailed.get("tool:call_1")).status).toBe("completed");
    const failed = after((state) => run(state, [ev("session.step.failed", { ...at, error }), ev("session.execution.failed", { error })]));
    expect(data(failed.get("tool:call_2"))).toMatchObject({ status: "failed", error });
    // The execution ends without a failure, as the reducer applies it (it settles the open call itself)...
    const interrupted = after((state) => run(state, [ev("session.execution.interrupted", { reason: "user" })]));
    expect(data(interrupted.get("tool:call_2")).status).toBe("canceled");
    // ...and as a re-read brings it: the idle record arrives and the message, with its call, is the same object.
    const reread = after((state) => {
      const idle = run(state, [ev("session.execution.interrupted", { reason: "user" })]).messages.find((message) => message.type === "idle")!;
      return { ...state, messages: [...state.messages, idle] };
    });
    expect(data(reread.get("tool:call_2")).status).toBe("canceled");
    expect(data(reread.get("tool:call_1")).status).toBe("completed");
  });
});

// One Claude usage-limit warning per outage.
describe("pool usage-limit warnings", () => {
  test("shows one pool warning for a burst of child and parent refusals, including background trailers", () => {
    const start = Date.parse("2026-11-11T20:00:00.000Z");
    const refused = "cc-proxy: all accounts are spent; retry in 60 seconds";
    const child = (id: string, message: string, offset = 0) =>
      ({
        type: "synthetic",
        id,
        description: id,
        text: `<background-result kind="subagent" state="error">\n${message}\n\nBackground work still running:\n- Code Mode script (cm_fixture)\n</background-result>`,
        metadata: { source: "subagent", state: "error", childID: id },
        time: { created: start + offset },
      }) as unknown as MessageInfo;
    const idle = (id: string, message: string, offset: number) =>
      ({ type: "idle", id, outcome: "failed", error: { type: "provider.unknown", message }, time: { created: start + offset } }) as unknown as MessageInfo;

    expect(projectChatRows([child("first-child", refused)])).toMatchObject([{ kind: "agent_message", props: { event: "usage-limited" } }]);
    expect(
      projectChatRows([
        child("first-child", refused),
        idle("first-parent", refused, 50),
        child("second-child", "Claude Code process exited with code 75. stderr: All accounts are spent; retry in 60 seconds", 100),
        idle("repeat-parent", refused, 200),
        child("real-error", "Unable to read repository", 300),
        idle("later-outage", refused, 120_000),
      ]),
    ).toMatchObject([
      { messageID: "first-parent", kind: "notification", props: { level: "warning" } },
      { messageID: "real-error", kind: "agent_message", props: { event: "errored" } },
      { messageID: "later-outage", kind: "notification", props: { level: "warning" } },
    ]);
  });

  test("shows the pool warning again for a refused message you send during the outage", () => {
    const start = Date.parse("2026-11-11T20:00:00.000Z");
    const refused = "cc-proxy: all accounts are spent; retry in 3798 seconds";
    const idle = (id: string, offset: number) =>
      ({ type: "idle", id, outcome: "failed", error: { type: "provider.unknown", message: refused }, time: { created: start + offset } }) as unknown as MessageInfo;
    const user = { type: "user", id: "retry", text: "Try again", time: { created: start + 60_000 } } as unknown as MessageInfo;
    expect(
      projectChatRows([idle("first", 0), user, idle("refused-retry", 61_000)])
        .filter((row) => row.kind === "notification")
        .map((row) => row.messageID),
    ).toEqual(["first", "refused-retry"]);
    // The warning names the expected reset.
    expect(projectChatRows([idle("first", 0)])).toMatchObject([
      { kind: "notification", props: { message: `Claude usage limited. Resets at ${formatTimeOfDay(Date.parse("2026-11-11T21:03:18.000Z"))}.` } },
    ]);
  });
});

// OpenCode 2.5.1 (#69281): a structured refusal finishes content-filter (raw refusal) with the
// refusal text kept, and the step fails with provider.content-filter. The blocked notice is that
// error row; the refusal text stays an ordinary assistant row, as Hoorse renders it.
describe("opencode 2.5.1 content-filter refusals", () => {
  test("a refused step shows the refusal text and the blocked notice", () => {
    const A = "msg_000000000002assistant0002";
    const state = run(EMPTY_TIMELINE, [
      ev("session.step.started", { assistantMessageID: A, agent: "build", model: { providerID: "openai", id: "gpt-x" }, started: 1500 }),
      ev("session.text.started", { assistantMessageID: A }),
      ev("session.text.delta", { assistantMessageID: A, delta: "I can't help with that." }),
      ev("session.step.failed", {
        assistantMessageID: A,
        finish: "content-filter",
        rawFinish: "refusal",
        error: { type: "provider.content-filter", message: "Provider blocked the response" },
      }),
    ]);
    const message = assistant(state);
    expect(message).toMatchObject({ finish: "content-filter", rawFinish: "refusal" });
    expect(projectChatRows(state.messages)).toMatchObject([
      { kind: "assistant_message", props: { message: "I can't help with that." } },
      { kind: "notification", props: { level: "error", message: "Provider blocked the response" } },
    ]);
  });

  // Rows test: a content-filter finish with no step error of its own
  // shows one error-level "Provider blocked the response" after any text, and registers as the
  // turn's failure so the idle failed record adds no second "Execution failed".
  test("a content-filter finish without an error shows the blocked notice after the text", () => {
    const blocked = {
      type: "assistant",
      id: "msg_blocked",
      agent: "build",
      model: { providerID: "openai", id: "gpt-x" },
      content: [{ type: "text", text: "I can't help with that request." }],
      finish: "content-filter",
      time: { created: 2, completed: 3 },
    } as unknown as MessageInfo;
    expect(projectChatRows([blocked])).toMatchObject([
      { kind: "assistant_message", props: { message: "I can't help with that request.", phase: "complete" } },
      { kind: "notification", props: { level: "error", message: "Provider blocked the response" } },
    ]);
    // Streaming before the idle record: the finish settles the turn (not running).
    const stream = createChatStream(S);
    const snapshot = stream.update([blocked]);
    expect(snapshot.running).toBe(false);
  });

  test("a step error wins over the content-filter notice", () => {
    const failedStep = {
      type: "assistant",
      id: "msg_blocked_err",
      agent: "build",
      model: { providerID: "openai", id: "gpt-x" },
      content: [{ type: "text", text: "I can't help with that request." }],
      finish: "content-filter",
      error: { type: "provider.unknown", message: "Provider refused the response" },
      time: { created: 2, completed: 3 },
    } as unknown as MessageInfo;
    expect(projectChatRows([failedStep]).filter((row) => row.kind === "notification")).toMatchObject([
      { kind: "notification", props: { level: "error", message: "Provider refused the response" } },
    ]);
  });

  test("an idle failed after a blocked step adds no second notice", () => {
    const blocked = {
      type: "assistant",
      id: "msg_blocked_idle_a",
      agent: "build",
      model: { providerID: "openai", id: "gpt-x" },
      content: [{ type: "text", text: "I can't help with that request." }],
      finish: "content-filter",
      time: { created: 2, completed: 3 },
    } as unknown as MessageInfo;
    const idle = {
      type: "idle",
      id: "msg_blocked_idle",
      outcome: "failed",
      error: { type: "execution.failed", message: "Execution failed" },
      time: { created: 4 },
    } as unknown as MessageInfo;
    expect(projectChatRows([blocked, idle]).filter((row) => row.kind === "notification")).toMatchObject([
      { kind: "notification", props: { level: "error", message: "Provider blocked the response" } },
    ]);
  });

  // An execute run that completed but contains an interrupted
  // sub-call is canceled, never completed; a failed sub-call still wins; a script that also
  // reached an MCP tool is not a delegation batch at all.
  test("an interrupted sub-call cancels the execute row; failed wins over canceled", () => {
    const executeRow = (toolCalls: unknown[]) =>
      ({
        type: "assistant",
        id: "msg_exec",
        agent: "build",
        model: { providerID: "p", id: "m" },
        content: [
          {
            type: "tool",
            id: "call_exec",
            name: "execute",
            time: { created: 1 },
            state: { status: "completed", input: { code: "return 1" }, content: [{ type: "text", text: "out" }], metadata: { toolCalls } },
          },
        ],
        time: { created: 1, completed: 2 },
      }) as unknown as MessageInfo;
    const statusOf = (toolCalls: unknown[]) =>
      projectChatRows([executeRow(toolCalls)]).find((row) => row.kind === "tool_call")?.props.status;
    expect(statusOf([{ tool: "delegation.subagent_list", status: "completed" }, { tool: "delegation.subagent_cancel", status: "interrupted" }])).toBe("canceled");
    expect(statusOf([{ tool: "delegation.subagent_cancel", status: "interrupted" }, { tool: "delegation.subagent_status", status: "error" }])).toBe("failed");
    // #68000: interrupted sub-calls are not failures; a web.* call's error still is.
    expect(statusOf([{ tool: "delegation.subagent_list", status: "interrupted" }, { tool: "web.webfetch", status: "error" }])).toBe("failed");
    expect(statusOf([{ tool: "delegation.subagent_list", status: "completed" }])).toBe("completed");
    expect(statusOf([{ tool: "delegation.subagent_cancel", status: "interrupted" }, { tool: "github.echo", status: "completed" }])).toBe("completed");
    expect(delegatedCallInterrupted({ toolCalls: [{ tool: "delegation.subagent_list", status: "interrupted" }] })).toBe(true);
    expect(delegatedCallInterrupted({ toolCalls: [{ tool: "delegation.subagent_list", status: "error" }] })).toBe(false);
  });

  test("a blocked detail rides in the notice text", () => {
    const idle = {
      type: "idle",
      id: "msg_cf_idle",
      outcome: "failed",
      error: { type: "provider.content-filter", message: "Provider blocked the response: Prompt blocked" },
      time: { created: 4 },
    } as unknown as MessageInfo;
    expect(projectChatRows([idle])).toMatchObject([
      { kind: "notification", props: { level: "error", message: "Provider blocked the response: Prompt blocked" } },
    ]);
  });
});

// OpenCode 2.5.1: a cc-proxy pool refusal can arrive typed provider.quota. Pool-refusal text
// first (Default's rule): recognized pool text keeps the pool treatment; Claude
// plan-limit quota and other provider quota errors render exactly as before this change.
describe("opencode 2.5.1 pool refusals typed provider.quota", () => {
  const start = Date.parse("2026-12-09T20:00:00.000Z");
  const idle = (id: string, error: unknown) =>
    ({ type: "idle", id, outcome: "failed", error, time: { created: start } }) as unknown as MessageInfo;

  test("cc-proxy text typed provider.quota is pool usage-limited with a local reset time", () => {
    expect(projectChatRows([idle("p1", { type: "provider.quota", message: "cc-proxy: all accounts are spent; retry in 120 seconds" })])).toMatchObject([
      {
        kind: "notification",
        poolRetryAt: start + 120_000,
        props: { level: "warning", message: `Claude usage limited. Resets at ${formatTimeOfDay(start + 120_000)}.` },
      },
    ]);
  });

  test("the API Error: 429 form typed provider.quota is pool usage-limited with a local reset time", () => {
    const message = `API Error: 429 {"type":"error","error":{"type":"rate_limit_error","message":"cc-proxy: all accounts are spent; retry in 120 seconds"}}`;
    expect(projectChatRows([idle("p2", { type: "provider.quota", message })])).toMatchObject([
      { kind: "notification", poolRetryAt: start + 120_000, props: { level: "warning" } },
    ]);
  });

  test("a Claude plan-limit quota renders exactly as before (plain error, provider text)", () => {
    const message = "Claude Code subscription limit reached (five hour). Resets at 12/9/2026, 3:00:00 PM EST.";
    const rows = projectChatRows([idle("p3", { type: "provider.quota", message, retryAfterMs: 3_600_000 })]);
    expect(rows).toMatchObject([{ kind: "notification", props: { level: "error", message } }]);
    expect("poolRetryAt" in rows[0]!).toBe(false);
  });

  test("a 402 provider quota stays a plain error with the provider's text", () => {
    const rows = projectChatRows([idle("p4", { type: "provider.quota", message: "Insufficient account funds", status: 402 })]);
    expect(rows).toMatchObject([{ kind: "notification", props: { level: "error", message: "Insufficient account funds" } }]);
    expect("poolRetryAt" in rows[0]!).toBe(false);
  });
});

test("a failure, an interruption and a retry each project one notice under its own key", () => {
  const idle = (id: string, error: unknown) => ({ type: "idle", id, outcome: "failed", error, time: { created: 1 } }) as unknown as MessageInfo;
  const retrying = {
    type: "assistant",
    id: "msg_retrying",
    agent: "build",
    model: { providerID: "p", id: "m" },
    content: [],
    retry: { attempt: 2, at: 9, error: { type: "rate", message: "" } },
    time: { created: 2 },
  } as unknown as MessageInfo;
  const notices = projectChatRows([idle("msg_aborted", { type: "aborted", message: "" }), idle("msg_failed", { type: "execution.failed", message: "" }), retrying]);
  expect(notices.filter((row) => row.kind === "notification")).toEqual([
    { key: "msg_aborted:error", messageID: "msg_aborted", kind: "notification", props: { level: "info", message: "Execution interrupted" } },
    { key: "msg_failed:error", messageID: "msg_failed", kind: "notification", props: { level: "error", message: "Execution failed" } },
    { key: "msg_retrying:retry", messageID: "msg_retrying", kind: "notification", props: { level: "warning", message: "Retrying (attempt 2): Provider request failed" } },
  ]);
});
