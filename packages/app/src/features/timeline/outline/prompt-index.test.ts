// visiblePromptIndex: a staged revert hides prompts from the boundary's place in the transcript
// (OpenCode 2.5.1 #68219). IDs do not sort in transcript order: a queued prompt keeps its admission
// ID and can sort before a reply delivered ahead of it, so ID order alone would hide that reply too.
import { POOL_RESUME_NAME, POOL_RESUME_PROMPT } from "@hoorse/protocol/pool-resume";
import { describe, expect, test } from "nsh/test";
import type { MessageInfo } from "../../../core";
import { createFixtureCore, fixtureIds, fixtureTransport } from "../../../core/fixtures";
import { createMessagePageReader } from "../../../core/model/fork";
import { resolveActivePromptID, type ChatPromptIndex } from "./model";
import type { HostStore } from "../../../core";
import { promptOf, readPromptIndex, visiblePromptIndex } from "./prompt-index";

const index = (ids: string[]): ChatPromptIndex => ({
  epoch: "e",
  prompts: ids.map((messageID) => ({ messageID, timestamp: "2026-01-01T00:00:00.000Z", preview: messageID })),
});
const ids = (value: ChatPromptIndex | null) => value?.prompts.map((prompt) => prompt.messageID);

describe("visiblePromptIndex", () => {
  test("a staged revert at a queued prompt keeps the reply delivered before it", () => {
    const value = visiblePromptIndex(index(["msg_1", "msg_2", "msg_4", "msg_3", "msg_5"]), [], { messageID: "msg_3" });
    expect(ids(value)).toEqual(["msg_1", "msg_2", "msg_4"]);
  });

  test("a staged revert past an automation prompt cuts at the boundary", () => {
    const value = visiblePromptIndex(index(["msg_001", "msg_aut_1_1", "msg_003", "msg_004"]), [], { messageID: "msg_004" });
    expect(ids(value)).toEqual(["msg_001", "msg_aut_1_1", "msg_003"]);
  });

  // The boundary can be a reply, not a prompt. The
  // queued prompt msg_0003 was admitted earlier (lower ID) but sits after the reply in the
  // transcript, so an ID-order cut would keep it; the transcript cut hides it.
  test("a staged revert at an assistant boundary cuts at its place in the transcript", () => {
    const transcript = ["msg_0001", "msg_0002", "msg_0004", "msg_0003", "msg_0005"];
    const value = visiblePromptIndex(index(["msg_0001", "msg_0003"]), [], { messageID: "msg_0004" }, transcript);
    expect(ids(value)).toEqual(["msg_0001"]);
  });

  test("a prompt the transcript has not loaded sits before a loaded boundary", () => {
    const transcript = ["msg_0001", "msg_0002", "msg_0004"];
    const value = visiblePromptIndex(index(["msg_0000", "msg_0001"]), [], { messageID: "msg_0004" }, transcript);
    expect(ids(value)).toEqual(["msg_0000", "msg_0001"]);
  });

  // The boundary is an older reply the transcript has not loaded. Every loaded message follows it, whatever
  // its ID sorts like: a queued prompt keeps its admission ID (lower than the boundary's) and an automation
  // prompt is msg_aut_*, which sorts before a boundary ID that starts with a letter after "a".
  test("a loaded prompt follows a boundary the transcript has not loaded, whatever its ID sorts like", () => {
    const transcript = ["msg_0100", "msg_aut_1", "msg_0300"];
    const value = visiblePromptIndex(index(["msg_0001", "msg_0100", "msg_aut_1", "msg_0300"]), [], { messageID: "msg_b0200" }, transcript);
    expect(ids(value)).toEqual(["msg_0001"]);
  });

  test("a boundary outside the index falls back to ID order", () => {
    const value = visiblePromptIndex(index(["msg_1", "msg_2", "msg_4", "msg_3", "msg_5"]), [], { messageID: "msg_25" });
    expect(ids(value)).toEqual(["msg_1", "msg_2"]);
  });
});

describe("readPromptIndex", () => {
  test("a kept index continues with new prompts without repeating the page it already read", async () => {
    const core = createFixtureCore();
    const fake = fixtureTransport(core);
    const host = core.host("local")!;
    const sessionID = fixtureIds.longTimeline;
    const epoch = () => "e";
    const first = await readPromptIndex({ host, sessionID, epoch });
    const timeline = fake.timelines.get(sessionID)!;
    const nextID = "msg_ffffffffffffzzzzzzzzzzzzzz";
    fake.timelines.set(sessionID, {
      ...timeline,
      messages: [
        ...timeline.messages,
        { id: nextID, type: "user", text: "A new prompt.", time: { created: Date.now() } } as MessageInfo,
      ],
    });
    const second = await readPromptIndex({ host, sessionID, epoch, kept: first });
    expect(second.prompts.map((prompt) => prompt.messageID)).toEqual([
      ...first.prompts.map((prompt) => prompt.messageID),
      nextID,
    ]);
    // Reading again with nothing new keeps the prompt list as it is.
    const third = await readPromptIndex({ host, sessionID, epoch, kept: second });
    expect(third.prompts.map((prompt) => prompt.messageID)).toEqual(second.prompts.map((prompt) => prompt.messageID));
  });
});

// OpenCode 2.6.1's `message.list` takes one `type` and no metadata filter, and a nonempty page always carries a next
// cursor (the one after it reads empty with none). An automation's prompt is a synthetic message, so the index reads
// the user and the synthetic messages as two paged reads and keeps the automation's.
const user = (id: string, created: number, text = id) => ({ id, type: "user", text, time: { created } }) as MessageInfo;
const wake = (id: string, created: number, text: string, name = "Nightly") =>
  ({
    id,
    type: "synthetic",
    text,
    time: { created },
    metadata: { source: "automation", automation: { id: "auto_1", name, run: created } },
  }) as unknown as MessageInfo;
const notice = (id: string, created: number) =>
  ({ id, type: "synthetic", text: "Child finished", time: { created }, metadata: { source: "subagent", childID: "ses_c" } }) as unknown as MessageInfo;

/** `largest`: a page asked for more messages than this passes the daemon's reply limit. */
function pagedHost(messages: MessageInfo[], pageSize = 2, largest = Infinity) {
  const calls: { type?: string; limit?: number; order?: "asc"; cursor?: string }[] = [];
  async function listMessages(_sessionID: string, query: (typeof calls)[number]) {
    calls.push(query);
    if (query.limit! > largest) throw Object.assign(new Error("The reply is too large."), { code: "too_large" });
    const all = messages.filter((message) => message.type === query.type);
    const from = query.cursor ? Number(query.cursor) : 0;
    const data = all.slice(from, from + pageSize);
    return { data, cursor: { next: data.length ? String(from + data.length) : null } };
  }
  const host = {
    api: { listMessages },
    readMessagePage: createMessagePageReader(({ sessionID, ...query }) => listMessages(sessionID, query as (typeof calls)[number]) as never),
  } as unknown as HostStore;
  return { host, calls };
}

describe("readPromptIndex with automation wakes", () => {
  test("lists a wake among the prompts, labelled as the timeline labels it, and leaves other synthetic messages out", async () => {
    const { host, calls } = pagedHost([
      user("msg_u1", 1, "First prompt"),
      wake("msg_aut_1", 2, "Run the nightly checks"),
      notice("msg_n1", 3),
      user("msg_u2", 4, "Second prompt"),
      notice("msg_n2", 5),
      wake("msg_aut_2", 6, "Run the nightly checks again", ""),
    ]);
    const index = await readPromptIndex({ host, sessionID: "ses_a", epoch: () => "e" });
    expect(index.prompts.map((prompt) => [prompt.messageID, prompt.preview])).toEqual([
      ["msg_u1", "First prompt"],
      ["msg_aut_1", "Automation: Nightly · Run the nightly checks"],
      ["msg_u2", "Second prompt"],
      ["msg_aut_2", "Automation · Run the nightly checks again"],
    ]);
    // The reply to a wake marks the wake, not the prompt before it.
    expect(resolveActivePromptID(index.prompts, "msg_a2", ["msg_u1", "msg_a1", "msg_aut_1", "msg_a2", "msg_u2"])).toBe("msg_aut_1");
    // 200 a page, oldest first: both reads page to their end.
    expect(calls.filter((call) => call.type === "user").map((call) => call.limit)).toEqual([200, 200]);
    expect(calls.filter((call) => call.type === "synthetic")[0]).toEqual({ type: "synthetic", limit: 200, order: "asc" });
  });

  test("another chat's message is a user message, and not one of the user's prompts", async () => {
    const theirs = { ...user("msg_p1", 2, "From another chat"), metadata: { sessionOrigin: { sessionID: "ses_other" } } } as MessageInfo;
    const { host } = pagedHost([user("msg_u1", 1), theirs]);
    const index = await readPromptIndex({ host, sessionID: "ses_a", epoch: () => "e" });
    expect(index.prompts.map((prompt) => prompt.messageID)).toEqual(["msg_u1"]);
  });

  // User messages carry their attachments' bytes, so 200 of them can pass the daemon's 8 MiB reply limit.
  test("a page too large for the host is asked again in halves, and later pages stay that size", async () => {
    const { host, calls } = pagedHost([user("msg_u1", 1), user("msg_u2", 2), user("msg_u3", 3)], 2, 60);
    const index = await readPromptIndex({ host, sessionID: "ses_a", epoch: () => "e" });
    expect(index.prompts.map((prompt) => prompt.messageID)).toEqual(["msg_u1", "msg_u2", "msg_u3"]);
    expect(calls.filter((call) => call.type === "user").map((call) => call.limit)).toEqual([200, 100, 50, 50, 50]);
  });

  test("a kept index resumes both reads where they stopped: one request each, no repeats", async () => {
    const messages = [user("msg_u1", 1), wake("msg_aut_1", 2, "Wake one"), user("msg_u2", 3)];
    const first = pagedHost(messages);
    const kept = await readPromptIndex({ host: first.host, sessionID: "ses_a", epoch: () => "e" });
    expect(kept.prompts.map((prompt) => prompt.messageID)).toEqual(["msg_u1", "msg_aut_1", "msg_u2"]);

    // Nothing new: each read asks once from its cursor.
    const idle = pagedHost(messages);
    const same = await readPromptIndex({ host: idle.host, sessionID: "ses_a", epoch: () => "e", kept });
    expect(same.prompts.map((prompt) => prompt.messageID)).toEqual(["msg_u1", "msg_aut_1", "msg_u2"]);
    expect(idle.calls).toEqual([
      { type: "user", limit: 200, cursor: kept.continuation },
      { type: "synthetic", limit: 200, cursor: kept.wakeContinuation },
    ]);

    // A wake and a prompt arrive: they follow what is kept, in the order they came.
    const more = pagedHost([...messages, wake("msg_aut_2", 4, "Wake two"), user("msg_u3", 5), notice("msg_n1", 6)]);
    const next = await readPromptIndex({ host: more.host, sessionID: "ses_a", epoch: () => "e", kept });
    expect(next.prompts.map((prompt) => prompt.messageID)).toEqual(["msg_u1", "msg_aut_1", "msg_u2", "msg_aut_2", "msg_u3"]);
    expect(more.calls.every((call) => call.cursor && !call.order)).toBe(true);
  });

  test("a kept index of another history epoch reads from the oldest", async () => {
    const { host, calls } = pagedHost([user("msg_u1", 1), wake("msg_aut_1", 2, "Wake")]);
    const kept = { epoch: "old", prompts: [], continuation: "9", wakeContinuation: "9" };
    await readPromptIndex({ host, sessionID: "ses_a", epoch: () => "new", kept });
    expect(calls.filter((call) => call.cursor === undefined).map((call) => call.order)).toEqual(["asc", "asc"]);
  });
});

describe("promptOf", () => {
  test("a prompt is searched by its shown text, attachment names, agents, skills and review comments, but not by what its text already mentions", () => {
    const message = {
      ...user("msg_u1", 1, "raw text"),
      metadata: {
        displayText: "Look at this",
        attachments: [{ name: "shot.png" }, { size: 3 }],
        comments: [{ comment: "rename it" }, { text: "typo" }, { subject: "line 3" }, { path: "a.ts" }, {}],
      },
      files: [{ name: "a.ts" }, { name: "b.ts", mention: true }, {}],
      agents: [{ name: "reviewer" }, { name: "inline", mention: true }],
      skills: [{ name: "deploy" }, { id: "skill_2" }, { name: "typed", mention: true }, {}],
    } as unknown as Extract<MessageInfo, { type: "user" }>;
    expect(promptOf(message).text!.split("\n")).toEqual(["Look at this", "shot.png", "a.ts", "Attachment", "@reviewer", "deploy", "skill_2", "rename it", "typo", "line 3", "a.ts"]);
  });

  test("a very long prompt is searched by its first 16 KiB and shows 120 characters", () => {
    const prompt = promptOf(user("msg_u2", 1, `${"word ".repeat(5000)}end`) as Extract<MessageInfo, { type: "user" }>);
    expect(prompt.text!.length).toBe(16 * 1024);
    expect(prompt.preview.length).toBe(120);
    expect(prompt.preview.endsWith("…")).toBe(true);
    expect(promptOf(user("msg_u3", 1, "short") as Extract<MessageInfo, { type: "user" }>).preview).toBe("short");
  });

  test("the quota-recovery prompt reads as its label alone, as the timeline shows it", () => {
    const recovery = wake("msg_aut_9", 1, POOL_RESUME_PROMPT, POOL_RESUME_NAME) as Extract<MessageInfo, { type: "synthetic" }>;
    expect(promptOf(recovery)).toMatchObject({ preview: "Automatic Claude quota recovery", text: "Automatic Claude quota recovery" });
  });
});
