// A page too large for the tunnel even at one message: the page reader halves the session's budget,
// then reads the message from `sessions.message_index`,
// and the stream shows a placeholder's notice where an oversized message was.
import { readyFixtureCore, until as waitForCondition } from "../fixtures/test-helpers";
import { describe, expect, test } from "nsh/test";
import { fixtureIds, fixtureTransport } from "../fixtures";
import { createMessagePageReader } from "../model/fork";
import { createNativeHistoryStream, nativeHistoryWork } from "../model/history-placeholders";
import { MESSAGE_CHUNK_LIMIT, OVERSIZE_MESSAGE_TEXT, messageIndexOutput, messagePlaceholder, type MessageIndexOutput } from "../model/message-index";
import type { MessageInfo } from "../types";

const until = (condition: () => boolean, what: string, timeout = 5000) => waitForCondition(condition, what, timeout);

async function ready() {
  const { core, host } = await readyFixtureCore({ offlineHost: false }, "the fixture host", 5000);
  const fake = fixtureTransport(core);
  return { core, host, fake };
}

const notices = (items: readonly { kind: string; id: string; message?: string }[]) =>
  items.filter((item) => item.kind === "notification" && item.message === OVERSIZE_MESSAGE_TEXT);

describe("message index recovery", () => {
  test("a message too large for any page is read back from the index; the budget stays at one", async () => {
    const { core, host, fake } = await ready();
    const id = fixtureIds.idle;
    const messages = fake.timelines.get(id)!.messages;
    const newest = messages[messages.length - 1]!;
    fake.tooLargeMessages.add(newest.id);
    const timeline = host.openSession(id);
    await until(() => timeline.state() !== "loading", "the timeline");
    expect(timeline.error()).toBeNull();
    expect(host.messagePageLimit(id)).toBe(1);
    expect(timeline.messages().map((message) => message.id)).toEqual([newest.id]);
    expect(timeline.messages()[0]).toEqual(newest);
    // One entry read, then its content (a single chunk).
    const reads = fake.messageIndexCalls.filter((call) => call.sessionID === id);
    expect(reads.map((call) => (call.content ? `content@${call.content.offset}` : "entry"))).toEqual(["entry", "content@0"]);
    // Older pages go on at the learned budget.
    expect(timeline.hasOlder()).toBe(true);
    await timeline.loadOlder();
    expect(timeline.messages().length).toBe(2);
    timeline.release();
    // The budget belongs to the timeline, including while its loaded range is resident.
    expect(host.messagePageLimit(id)).toBe(1);
    fake.emit("session.deleted", { sessionID: id });
    expect(host.messagePageLimit(id)).toBeUndefined();
    core.dispose();
  });

  test("a message over 32 MiB shows as a notice in its place; history that changes mid-read fails", async () => {
    const { core, host, fake } = await ready();
    const id = fixtureIds.idle;
    const messages = fake.timelines.get(id)!.messages;
    const user = [...messages].reverse().find((message) => message.type === "user")!;
    const after = messages.slice(messages.indexOf(user) + 1);
    // Every page from the newest down to the user prompt has one oversized message in it.
    fake.tooLargeMessages.add(user.id);
    for (const message of after) fake.tooLargeMessages.add(message.id);
    fake.oversizeMessages.add(user.id);
    const timeline = host.openSession(id);
    await until(() => timeline.state() !== "loading", "the timeline");
    while (!timeline.messages().some((message) => message.id === user.id) && timeline.hasOlder()) await timeline.loadOlder();
    const placeholder = timeline.messages().find((message) => message.id === user.id)!;
    expect(placeholder.metadata?.hoorseMessageTooLarge).toBe(true);
    const items = [...timeline.stream().items, ...timeline.stream().head];
    expect(notices(items).map((item) => item.id)).toEqual([`${user.id}:too-large`]);
    // The placeholder's own user row is replaced by the notice.
    expect(items.some((item) => item.kind === "user_message" && item.messageId === user.id)).toBe(false);
    timeline.release();

    // In a fresh read of another session, the message changes between its entry and its content.
    fake.emit("session.execution.succeeded", { sessionID: fixtureIds.longTimeline });
    const longMessages = fake.timelines.get(fixtureIds.longTimeline)!.messages;
    fake.tooLargeMessages.add(longMessages[longMessages.length - 1]!.id);
    fake.addRpcHandler((method, input) =>
      method === "sessions.message_index" && input?.content ? { output: { data: [], cursor: {}, content: { state: "changed" } } } : undefined,
    );
    const changed = host.openSession(fixtureIds.longTimeline);
    await until(() => changed.state() !== "loading", "the failed read");
    expect(changed.error()).toBe("Session history changed while loading. Try again.");
    changed.release();
    core.dispose();
  });

  test("a message over one chunk is read in 2 MiB pieces", async () => {
    let calls = 0;
    const big = { id: "msg_big", type: "user", time: { created: 1 }, text: "x".repeat(MESSAGE_CHUNK_LIMIT + 1000) } as MessageInfo;
    // ASCII JSON: a character per byte.
    const json = JSON.stringify(big);
    const bytes = { length: json.length };
    const sha = "a".repeat(64);
    const entry = { id: big.id, type: "user", time: { created: 1 }, byteSize: bytes.length, sha256: sha };
    const read = createMessagePageReader(
      async () => {
        throw Object.assign(new Error("The reply is too large."), { code: "too_large" });
      },
      new Map([["ses_big", 1]]),
      async (input): Promise<MessageIndexOutput> => {
        calls++;
        if (!input.content) return { data: [entry], cursor: {} };
        const { offset } = input.content;
        const end = Math.min(offset + MESSAGE_CHUNK_LIMIT, bytes.length);
        return {
          data: [entry],
          cursor: {},
          content: { state: "ready", id: big.id, sha256: sha, byteSize: bytes.length, offset, data: btoa(json.slice(offset, end)), nextOffset: end === bytes.length ? null : end },
        };
      },
    );
    const page = await read({ sessionID: "ses_big", limit: 20, order: "desc" });
    expect(calls).toBe(3);
    expect(page.data[0]).toEqual(big);
  });
});

describe("history placeholders", () => {
  const user = (id: string, created: number, text = id): MessageInfo => ({ type: "user", id, time: { created }, text });

  test("an oversized assistant reply leaves a notice; synthetic and idle keep their place", () => {
    const stream = createNativeHistoryStream("ses_p");
    const assistant = messagePlaceholder({ id: "msg_02", type: "assistant", time: { created: 2 }, byteSize: 1 });
    const idle = messagePlaceholder({ id: "msg_03", type: "idle", time: { created: 3 }, byteSize: 1, outcome: "succeeded" });
    const messages = [user("msg_01", 1), assistant, idle, user("msg_04", 4)];
    const snapshot = stream.update(messages);
    const items = [...snapshot.items, ...snapshot.head];
    const kinds = items.map((item) => (item.kind === "notification" ? `notice:${item.messageId}` : `${item.kind}:${item.messageId}`));
    expect(kinds.filter((kind) => kind.startsWith("notice"))).toEqual(["notice:msg_02", "notice:msg_03"]);
    expect(kinds.indexOf("notice:msg_02")).toBeGreaterThan(kinds.indexOf("user_message:msg_01"));
    expect(kinds.indexOf("notice:msg_03")).toBeLessThan(kinds.indexOf("user_message:msg_04"));
    // The same input keeps the same snapshot.
    expect(stream.update([...messages]).items).toBe(snapshot.items);
  });

  test("a streamed delta projects only the changed tail, not every loaded message", () => {
    const assistant = (id: string, created: number, text: string): MessageInfo =>
      ({
        id,
        type: "assistant",
        agent: "build",
        model: { providerID: "p", id: "m" },
        content: [{ type: "text", text }],
        time: { created, completed: created + 1 },
        finish: "stop",
      }) as unknown as MessageInfo;
    const messages: MessageInfo[] = [];
    for (let index = 0; index < 100; index++) {
      messages.push(user(`u${index}`, index * 10), assistant(`a${index}`, index * 10 + 1, `reply ${index}`));
    }
    const stream = createNativeHistoryStream("ses_history_perf");
    stream.update(messages);
    const before = nativeHistoryWork.projects;
    const next = messages.slice();
    const last = next[next.length - 1] as { content: { type: "text"; text: string }[] } & MessageInfo;
    next[next.length - 1] = {
      ...last,
      content: [{ type: "text", text: "reply 99 grew" }],
    } as MessageInfo;
    const snapshot = stream.update(next);
    expect(nativeHistoryWork.projects - before).toBe(1);
    expect([...snapshot.items, ...snapshot.head].some((item) => item.kind === "assistant_message" && item.text === "reply 99 grew")).toBe(true);
  });

  test("a Side chat shows only what was said after it was made", () => {
    const stream = createNativeHistoryStream("ses_side", 100, 100);
    const snapshot = stream.update([user("msg_01", 10, "inherited"), user("msg_02", 150, "new")]);
    const texts = [...snapshot.items, ...snapshot.head].flatMap((item) => (item.kind === "user_message" ? [item.text] : []));
    expect(texts).toEqual(["new"]);
  });
});

describe("message index reply boundary", () => {
  test("a reply with two entries, no cursor or no object is refused", () => {
    const entry = { id: "msg_1", type: "user", time: { created: 1 }, byteSize: 2 };
    expect(messageIndexOutput({ data: [], cursor: {} })).toEqual({ data: [], cursor: {} });
    const missingTime = { id: "msg_1", type: "user", byteSize: 2 };
    for (const reply of [
      { data: [entry, entry], cursor: {} },
      { data: [entry] },
      null,
      "page",
      { data: [] },
      { data: [missingTime], cursor: {} },
    ])
      expect(() => messageIndexOutput(reply)).toThrow("Invalid native message recovery content");
  });
});
