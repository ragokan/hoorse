import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Activity, type ActivityBackend, CHANGED_DELAY_MS, plainText, summarize } from "./activity";

const user = (created: number, text: string, author?: string) => ({
  id: `msg_u${created}`,
  type: "user",
  time: { created },
  text,
  ...(author ? { metadata: { trustme: { author } } } : {}),
});
const reply = (created: number, text: string) => ({
  id: `msg_a${created}`,
  type: "assistant",
  time: { created, completed: created + 5 },
  content: [
    { type: "reasoning", text: "thinking" },
    { type: "text", text },
  ],
});
const idle = (created: number) => ({
  id: `msg_i${created}`,
  type: "idle",
  time: { created },
  outcome: "succeeded",
});

test("a message reads as one plain line of at most 140 characters", () => {
  expect(plainText("## Plan\n\n- **Buy** `seeds`\n- see [the guide](https://example.test/x)")).toBe(
    "Plan Buy seeds see the guide",
  );
  expect(plainText("Here:\n```ts\nconst x = 1;\n```\nDone")).toBe("Here: Done");
  const long = plainText("ş".repeat(200));
  expect(Array.from(long)).toHaveLength(140);
  expect(long.endsWith("…")).toBe(true);
});

test("the last message is the newest user message or reply with text; tool steps and markers don't count", () => {
  const toolStep = {
    id: "msg_t",
    type: "assistant",
    time: { created: 40 },
    content: [{ type: "tool", name: "read" }],
  };
  expect(
    summarize([
      idle(50),
      toolStep,
      reply(30, "Watered the **tomatoes**"),
      user(20, "Water them", "sam"),
    ]),
  ).toEqual({
    last: { text: "Watered the tomatoes", time: 30, role: "assistant" },
    replies: [35],
    newest: 50,
  });
  expect(summarize([user(20, "Water them", "sam"), reply(10, "Hi")]).last).toEqual({
    text: "Water them",
    time: 20,
    role: "user",
    author: "sam",
  });
  expect(summarize([])).toEqual({ replies: [], newest: 0 });
});

function fakeOpenCode() {
  const messages = new Map<string, unknown[]>();
  const sessions = new Map<string, { directory: string; viewed?: number }>();
  const running = new Set<string>();
  const pending: string[] = [];
  let reads = 0;
  const backend: ActivityBackend = {
    async messages(id) {
      reads++;
      return messages.get(id) ?? [];
    },
    async running() {
      return new Set(running);
    },
    async session(id) {
      return sessions.get(id) ?? null;
    },
    async pending(asked) {
      const ids = new Set(asked.map((session) => session.id));
      return pending.filter((id) => ids.has(id));
    },
  };
  return { backend, messages, sessions, running, pending, reads: () => reads };
}

async function withActivity(
  run: (fixture: {
    activity: Activity;
    oc: ReturnType<typeof fakeOpenCode>;
    root: string;
    clock: { now: number };
    changes: () => number;
  }) => Promise<void>,
) {
  const root = await mkdtemp(join(tmpdir(), "trustme-activity-"));
  const oc = fakeOpenCode();
  const clock = { now: 1_000 };
  let changes = 0;
  const activity = new Activity({
    root,
    backend: oc.backend,
    mainSessions: () => new Set(["ses_garden"]),
    changed: () => changes++,
    log: () => {},
    now: () => clock.now,
  });
  try {
    await run({ activity, oc, root, clock, changes: () => changes });
  } finally {
    activity.stop();
    await rm(root, { recursive: true, force: true });
  }
}

const garden = { directory: "/home/agents/garden", mainSessionId: "ses_garden" };
const notes = { directory: "/home/agents/notes" };

test("OpenCode 2.6's automation prompt is the last message, sent by nobody; other synthetic notes don't count", () => {
  const scheduled = {
    id: "msg_s30",
    type: "synthetic",
    time: { created: 30 },
    text: "Check the **garden**",
    metadata: { source: "automation" },
  };
  const note = { id: "msg_n40", type: "synthetic", time: { created: 40 }, text: "Image saved" };
  expect(summarize([note, scheduled, user(20, "Water them", "sam")])).toEqual({
    last: { text: "Check the garden", time: 30, role: "user" },
    replies: [],
    newest: 40,
  });
});
test("activity: running turn, waiting requests in the agent's sessions, and each person's own unread replies", async () => {
  await withActivity(async ({ activity, oc, root, clock }) => {
    oc.sessions.set("ses_garden", { directory: garden.directory, viewed: 30 });
    oc.sessions.set("ses_helper", { directory: garden.directory + "/beds" });
    oc.sessions.set("ses_other", { directory: "/home/coding" });
    oc.messages.set("ses_garden", [reply(40, "Second"), reply(20, "First"), user(10, "Hi", "sam")]);
    oc.running.add("ses_garden").add("ses_helper").add("ses_other");
    oc.pending.push("ses_helper", "ses_helper", "ses_other");

    const sam = await activity.of("sam", [garden, notes]);
    // Sam's first look starts from OpenCode's shared read time (30): one reply after it.
    expect(sam.get(garden.directory)).toEqual({
      lastMessage: { text: "Second", time: 40, role: "assistant" },
      running: true,
      needsYou: 2,
      unread: 1,
    });
    expect(sam.get(notes.directory)).toEqual({ running: false, needsYou: 0, unread: 0 });

    clock.now = 100;
    activity.read("sam", "ses_garden");
    expect((await activity.of("sam", [garden])).get(garden.directory)?.unread).toBe(0);
    // Robin keeps their own read state.
    expect((await activity.of("robin", [garden])).get(garden.directory)?.unread).toBe(1);

    const file = join(root, "daemon", "reads.json");
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({
      reads: { sam: { ses_garden: 100 }, robin: { ses_garden: 30 } },
    });
    expect((await stat(file)).mode & 0o777).toBe(0o600);
  });
});

test("events: the conversation is reread after it changes, and the apps hear once per burst", async () => {
  await withActivity(async ({ activity, oc, changes }) => {
    oc.sessions.set("ses_garden", { directory: garden.directory });
    oc.messages.set("ses_garden", [user(10, "Hi")]);
    await activity.of("sam", [garden]);
    await activity.of("sam", [garden]);
    expect(oc.reads()).toBe(1);

    oc.messages.set("ses_garden", [reply(20, "Hello"), user(10, "Hi")]);
    activity.observe({ type: "session.text.delta", data: { sessionID: "ses_garden" } });
    activity.observe({ type: "session.execution.succeeded", data: { sessionID: "ses_garden" } });
    activity.observe({ type: "session.text.ended", data: { sessionID: "ses_garden" } });
    // Another session's turn is no agent's main conversation.
    activity.observe({ type: "session.execution.started", data: { sessionID: "ses_coding" } });
    expect((await activity.of("sam", [garden])).get(garden.directory)?.lastMessage?.text).toBe(
      "Hello",
    );
    await Bun.sleep(CHANGED_DELAY_MS + 100);
    expect(changes()).toBe(1);

    activity.observe({ type: "permission.asked", data: { id: "per_1", sessionID: "ses_helper" } });
    activity.observe({ type: "permission.replied", data: { requestID: "per_1" } });
    await Bun.sleep(CHANGED_DELAY_MS + 100);
    expect(changes()).toBe(2);

    activity.observe({ type: "session.execution.started", data: { sessionID: "ses_coding" } });
    await Bun.sleep(CHANGED_DELAY_MS + 100);
    expect(changes()).toBe(2);

    // A cleared chat (a committed revert) has no last message, and the apps hear of it.
    oc.messages.set("ses_garden", []);
    activity.observe({ type: "session.revert.committed", data: { sessionID: "ses_garden" } });
    expect((await activity.of("sam", [garden])).get(garden.directory)?.lastMessage).toBeUndefined();
    await Bun.sleep(CHANGED_DELAY_MS + 100);
    expect(changes()).toBe(3);

    // A new stream may have missed events: the conversation is reread.
    const before = oc.reads();
    activity.observe({ type: "server.connected", data: {} });
    await activity.of("sam", [garden]);
    expect(oc.reads()).toBe(before + 1);
  });
});

test("activity: a part OpenCode can't answer reads as none instead of failing the list", async () => {
  await withActivity(async ({ activity, oc }) => {
    oc.backend.running = async () => {
      throw new Error("OpenCode is restarting");
    };
    oc.backend.messages = async () => {
      throw new Error("OpenCode is restarting");
    };
    expect((await activity.of("sam", [garden])).get(garden.directory)).toEqual({
      running: false,
      needsYou: 0,
      unread: 0,
    });
  });
});
