// The queue-first cleanup journal: what survives a restart and what each kind of journal cancels. Host and storage are
// faked at the calls the cleanup makes.
//   nsh test src/features/composer/queue-first.test.ts
import { Storage } from "nsh";
import { expect, test } from "nsh/test";
import { ApiError } from "../../core/api";
import { openQueueCleanup, queueCleanup, queueFirstAdmission, type QueueCleanupJournal } from "./queue-first";

async function until(condition: () => boolean, what: string, timeout = 3000) {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeout) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** `queued`: the inbox as each listing finds it; `delivered`: messages the runner already took. */
function fakeHost(opts: { queued?: string[][]; delivered?: string[]; failCancel?: () => boolean; checkDown?: boolean } = {}) {
  const log: string[] = [];
  let listing = 0;
  const host = {
    cancelQueued: async (_session: string, id: string) => {
      if (opts.failCancel?.()) throw new Error("offline");
      log.push(`cancel ${id}`);
    },
    api: {
      listInbox: async () => {
        const ids = opts.queued?.[Math.min(listing++, opts.queued.length - 1)] ?? [];
        return ids.map((id) => ({ id, delivery: "queue" }));
      },
      getMessage: async (_session: string, id: string) => {
        if (opts.checkDown) throw new ApiError("down", 500);
        if (!opts.delivered?.includes(id)) throw new ApiError("gone", 404);
        return {};
      },
    },
  } as never;
  return { host, log };
}

function setup(saved: QueueCleanupJournal | null, opts: Parameters<typeof fakeHost>[0] = {}) {
  const { host, log } = fakeHost(opts);
  const writes: Array<QueueCleanupJournal | null> = [];
  const storage = {
    read: async () => saved,
    write: async (value: QueueCleanupJournal | null) => void writes.push(value),
  };
  const task = openQueueCleanup(host, "ses_1", storage);
  return { task, log, writes };
}
async function cleared(task: ReturnType<typeof setup>["task"]) {
  await task.ready; // the saved journal is read; its cleanup is running
  await until(() => !task.state().pending && !task.state().running, "the cleanup to finish");
}

test("a cancel journal saved before a restart finishes: the original is cancelled, and the copy too once the original was delivered", async () => {
  const { task, log, writes } = setup(
    { kind: "cancel", pairs: [{ original: "a", copy: "a2" }, { original: "b", copy: "b2" }] },
    { queued: [["a", "b"]], delivered: ["b"] },
  );
  await cleared(task);
  expect(log).toEqual(["cancel a", "cancel b", "cancel b2"]);
  // Each pair is marked before its original is cancelled, so a second restart does not cancel the copy of a pair that never ran.
  expect(writes.some((write) => write?.kind === "cancel" && write.pairs[0]?.cancelling === true)).toBe(true);
  expect(writes.at(-1)).toBeNull();
  expect(task.state().error).toBeUndefined();
  task.dispose();
});

test("a pair whose original left the queue unmarked only has its copy cancelled", async () => {
  const { task, log } = setup({ kind: "cancel", pairs: [{ original: "a", copy: "a2" }] }, { queued: [[]] });
  await cleared(task);
  expect(log).toEqual(["cancel a2"]);
  task.dispose();
});

test("a withdraw journal cancels its prompts, then again any that arrived late", async () => {
  const { task, log, writes } = setup({ kind: "withdraw", ids: ["x", "y"] }, { queued: [["x", "y"], ["y"]] });
  await cleared(task);
  expect(log).toEqual(["cancel x", "cancel y", "cancel y"]);
  expect(writes.at(-1)).toBeNull();
  task.dispose();
});

test("a failed cleanup keeps its journal and says why; Retry finishes it", async () => {
  let offline = true;
  const { task, log, writes } = setup({ kind: "withdraw", ids: ["x"] }, { queued: [["x"], []], failCancel: () => offline });
  await until(() => task.state().error !== undefined, "the failure");
  expect(task.state()).toMatchObject({ pending: true, running: false });
  expect(writes.at(-1)).toEqual({ kind: "withdraw", ids: ["x"] });
  offline = false;
  await task.retry();
  expect(log).toEqual(["cancel x"]);
  expect(task.state()).toEqual({ pending: false, running: false, error: undefined });
  expect(writes.at(-1)).toBeNull();
  task.dispose();
});

test("a delivery check that fails for any reason but not-found is retried, never read as not delivered", async () => {
  const { task, log, writes } = setup({ kind: "cancel", pairs: [{ original: "a", copy: "a2", cancelling: true }] }, { queued: [["a"]], delivered: ["a"], checkDown: true });
  await until(() => task.state().error !== undefined, "the failure");
  expect(log).toEqual(["cancel a"]); // the copy stays queued until the check can answer
  expect(writes.at(-1)).toEqual({ kind: "cancel", pairs: [{ original: "a", copy: "a2", cancelling: true }] });
  task.dispose();
});

test("queueing first waits behind a cleanup that is still pending", async () => {
  const { task } = setup({ kind: "withdraw", ids: ["x"] }, { queued: [["x"]], failCancel: () => true });
  await until(() => task.state().error !== undefined, "the failure");
  await expect(task.enqueue({ kind: "withdraw", ids: ["z"] })).rejects.toThrow("Finish the previous queue cleanup");
  task.dispose();
});

test("a journal that cannot be read shows its error and keeps the cleanup pending", async () => {
  const task = openQueueCleanup({} as never, "ses_1", { read: async () => Promise.reject(new Error("unreadable")), write: async () => {} });
  await task.ready;
  expect(task.state().pending).toBe(true);
  expect(task.state().error instanceof Error).toBe(true);
  task.dispose();
});

const savedKey = (hostId: string, sessionID: string) => `@hoorse:queue-cleanup:${JSON.stringify([hostId, sessionID])}`;

test("the journal is kept in Storage: a saved one is finished after a restart and then removed", async () => {
  const { host, log } = fakeHost({ queued: [["x", "y"], []] });
  const key = savedKey("h-saved", "ses_saved");
  await Storage.setItem(key, JSON.stringify({ kind: "withdraw", ids: ["x", "y"] }));
  const task = queueCleanup(host, "h-saved", "ses_saved");
  expect(queueCleanup(host, "h-saved", "ses_saved")).toBe(task);
  await cleared(task);
  expect(log).toEqual(["cancel x", "cancel y"]);
  expect((await Storage.getItem(key)) ?? null).toBeNull();
  task.dispose();
});

test("a saved journal that is not one of the two kinds, or has a malformed pair, is unreadable and stays saved", async () => {
  const bad = [
    "not json",
    "null",
    JSON.stringify({ kind: "other", ids: ["x"] }),
    JSON.stringify({ kind: "withdraw", ids: ["x", 7] }),
    JSON.stringify({ kind: "cancel", pairs: [{ original: "a" }] }),
    JSON.stringify({ kind: "cancel", pairs: [{ original: "a", copy: "a2", cancelling: "yes" }] }),
  ];
  for (const [index, raw] of bad.entries()) {
    const { host, log } = fakeHost({ queued: [["x"]] });
    const key = savedKey("h-bad", `ses_bad${index}`);
    await Storage.setItem(key, raw);
    const task = queueCleanup(host, "h-bad", `ses_bad${index}`);
    await task.ready;
    expect([raw, task.state().error instanceof Error, task.state().pending]).toEqual([raw, true, true]);
    expect(log).toEqual([]);
    expect(await Storage.getItem(key)).toBe(raw);
    task.dispose();
    await Storage.removeItem(key);
  }
});

test("Queue first admits the new prompt, then a copy of each queued prompt (its files by uri or as data, agents, skills, metadata), and journals the pairs", async () => {
  const sent: Array<Record<string, unknown>> = [];
  const queued = [
    {
      id: "msg_q1",
      type: "user",
      delivery: "queue",
      payload: {
        text: "one",
        files: [
          { name: "a.png", mime: "image/png", data: "", source: { type: "uri", uri: "file:///a.png" }, description: "the chart", mention: true },
          { name: "b.txt", mime: "text/plain", uri: "https://example.com/b.txt" },
          { name: "c.bin", mime: "application/octet-stream", data: "QUJD" },
        ],
        agents: [{ name: "reviewer" }],
        skills: [{ id: "deploy" }],
        metadata: { note: 1 },
      },
    },
    { id: "msg_q2", type: "user", delivery: "queue", payload: { text: "two" } },
  ];
  const writes: Array<QueueCleanupJournal | null> = [];
  const host = {
    cancelQueued: async () => undefined,
    sendPrompt: async (_session: string, prompt: Record<string, unknown>) => void sent.push(prompt),
    api: { listInbox: async () => queued, getMessage: async () => Promise.reject(new ApiError("gone", 404)) },
  } as never;
  const task = openQueueCleanup(host, "ses_1", { read: async () => null, write: async (value) => void writes.push(value) });
  await queueFirstAdmission(host, task)({ id: "msg_new", sessionID: "ses_1", text: "first", files: [] }, { signal: new AbortController().signal });
  await cleared(task);
  expect(sent.map((prompt) => [prompt.text, prompt.resume, prompt.delivery])).toEqual([["first", true, "queue"], ["one", false, "queue"], ["two", false, "queue"]]);
  expect(sent[0]!.id).toBe("msg_new");
  expect("files" in sent[0]!).toBe(false);
  expect(sent[1]).toMatchObject({
    files: [
      { uri: "file:///a.png", name: "a.png", description: "the chart", mention: true, source: { type: "uri", uri: "file:///a.png" } },
      { uri: "https://example.com/b.txt", name: "b.txt" },
      { uri: "data:application/octet-stream;base64,QUJD", name: "c.bin" },
    ],
    agents: [{ name: "reviewer" }],
    skills: [{ id: "deploy" }],
    metadata: { note: 1 },
  });
  const copies = sent.slice(1).map((prompt) => prompt.id);
  expect(new Set([...copies, "msg_q1", "msg_q2"]).size).toBe(4);
  expect(writes.find((value) => value?.kind === "cancel")).toEqual({
    kind: "cancel",
    pairs: [
      { original: "msg_q1", copy: copies[0] },
      { original: "msg_q2", copy: copies[1] },
    ],
  });
  task.dispose();
});

test("Queue first leaves another chat's message, a parent's and a system note where they are: none is copied or cancelled", async () => {
  const sent: Array<Record<string, unknown>> = [];
  const queued = [
    { id: "msg_peer", type: "synthetic", delivery: "queue", payload: { text: "peer", metadata: { source: "opencode-improved.peer" } } },
    { id: "msg_watch", type: "synthetic", delivery: "queue", payload: { text: "watch", metadata: { source: "work-watch" } } },
    { id: "msg_parent", type: "user", delivery: "queue", payload: { text: "from the parent", metadata: { opencodeImprovedInput: { type: "parent-work", kind: "parent-send" } } } },
    { id: "msg_mine", type: "user", delivery: "queue", payload: { text: "mine" } },
  ];
  const writes: Array<QueueCleanupJournal | null> = [];
  const host = {
    cancelQueued: async () => undefined,
    sendPrompt: async (_session: string, prompt: Record<string, unknown>) => void sent.push(prompt),
    api: { listInbox: async () => queued, getMessage: async () => Promise.reject(new ApiError("gone", 404)) },
  } as never;
  const task = openQueueCleanup(host, "ses_1", { read: async () => null, write: async (value) => void writes.push(value) });
  await queueFirstAdmission(host, task)({ id: "msg_new", sessionID: "ses_1", text: "first", files: [] }, { signal: new AbortController().signal });
  await cleared(task);
  expect(sent.map((prompt) => prompt.text)).toEqual(["first", "mine"]);
  expect(writes.find((value) => value?.kind === "cancel")).toEqual({ kind: "cancel", pairs: [{ original: "msg_mine", copy: sent[1]!.id as string }] });
  task.dispose();
});
