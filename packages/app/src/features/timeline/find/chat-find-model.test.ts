// ChatFindModel: the query is searched once typing pauses, the host's locations are walked message by
// message and the position reads "n of m" across the whole chat. The host is faked at its four operations.
//   nsh test src/features/timeline/find/chat-find-model.test.ts
import { expect, test } from "nsh/test";
import { type ChatFindFailure, type ChatFindLocation, ChatFindModel, type ChatFindOperations, chatFindStatus } from "./chat-find-model";

async function until(condition: () => boolean, what: string, timeout = 3000) {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeout) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** A host holding `counts` matches per message, in message order; `reveal` answers with the occurrence it was asked for (-1: the last). */
function host(counts: Record<string, number>, overrides: Partial<ChatFindOperations> = {}, loaded = Object.keys(counts)) {
  const log: string[] = [];
  const ops: ChatFindOperations = {
    search: async (query) => {
      log.push(`search ${query}`);
      return { epoch: "e1", locations: Object.entries(counts).map(([itemID, count]): ChatFindLocation => ({ itemID, count })) };
    },
    load: async (_epoch, itemID) => void log.push(`load ${itemID}`),
    reveal: async (itemID, _query, occurrence) => {
      log.push(`reveal ${itemID} ${occurrence}`);
      const count = counts[itemID] ?? 0;
      return { occurrence: occurrence === -1 ? count - 1 : occurrence, count };
    },
    clear: () => void log.push("clear"),
    ...overrides,
  };
  const model = new ChatFindModel(ops);
  model.updateHistory("e1", loaded.map((id) => ({ id })));
  model.open();
  return { model, log, ops };
}

const status = (model: ChatFindModel) => chatFindStatus(model.state());
const ready = (model: ChatFindModel) => until(() => model.state().phase === "ready" || model.state().phase === "error", "the search to settle");
async function step(model: ChatFindModel, move: () => void) {
  move(); // goes to "loading" synchronously
  await ready(model);
}

test("typing searches once, after the last keystroke, and counts matches across every message", async () => {
  const { model, log } = host({ m1: 2, m2: 1, m3: 3 });
  model.setQuery("f");
  model.setQuery("fo");
  model.setQuery("foo");
  expect(status(model)).toBe("Searching…");
  await ready(model);
  expect(log.filter((line) => line.startsWith("search"))).toEqual(["search foo"]);
  expect(model.state()).toMatchObject({ phase: "ready", selectedItemId: "m1", occurrence: 0, count: 6 });
  expect(status(model)).toBe("1 of 6");
});

test("Next walks the occurrences of a message, then the next messages, and wraps; Previous wraps back to the last occurrence", async () => {
  const { model } = host({ m1: 2, m2: 1, m3: 3 });
  model.setQuery("foo");
  await ready(model);
  const seen: string[] = [];
  for (let i = 0; i < 6; i++) {
    await step(model, model.next);
    seen.push(`${status(model)} ${model.state().selectedItemId}`);
  }
  expect(seen).toEqual(["2 of 6 m1", "3 of 6 m2", "4 of 6 m3", "5 of 6 m3", "6 of 6 m3", "1 of 6 m1"]);
  await step(model, model.previous);
  expect(`${status(model)} ${model.state().selectedItemId}`).toBe("6 of 6 m3");
});

test("a message whose rendered text no longer holds the query is dropped from the count", async () => {
  const stale = host({ m1: 1, m2: 2 }, { reveal: async (itemID) => (itemID === "m1" ? { occurrence: 0, count: 0 } : { occurrence: 0, count: 2 }) });
  stale.model.setQuery("foo");
  await ready(stale.model);
  expect(stale.model.state()).toMatchObject({ selectedItemId: "m2", occurrence: 0, count: 2 });
  const none = host({ m1: 1 }, { reveal: async () => ({ occurrence: 0, count: 0 }) });
  none.model.setQuery("foo");
  await ready(none.model);
  expect(none.model.state()).toMatchObject({ phase: "ready", selectedItemId: null, count: 0 });
  expect(status(none.model)).toBe("No matches");
  expect(none.log.at(-1)).toBe("clear");
});

test("a match in a page that is not loaded is loaded first and shown once it arrives", async () => {
  const { model, log, ops } = host({ m9: 1 }, {}, []);
  ops.load = async (_epoch, itemID) => {
    log.push(`load ${itemID}`);
    setTimeout(() => model.updateHistory("e1", [{ id: itemID }]), 20);
  };
  model.setQuery("foo");
  await ready(model);
  expect(log.filter((line) => line !== "clear")).toEqual(["search foo", "load m9", "reveal m9 0"]);
  expect(model.state()).toMatchObject({ phase: "ready", selectedItemId: "m9", count: 1 });
});

test("a result for an older query never shows over the newer one", async () => {
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  const { model } = host({ m1: 1 }, {
    search: async (query) => {
      if (query === "one") await held;
      return { epoch: "e1", locations: query === "one" ? [{ itemID: "m1", count: 5 }] : [{ itemID: "m1", count: 1 }] };
    },
  });
  model.setQuery("one");
  await new Promise((resolve) => setTimeout(resolve, 150));
  model.setQuery("two");
  release();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(model.state().phase).toBe("searching"); // the late answer for "one" changed nothing
  await ready(model);
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(model.state()).toMatchObject({ query: "two", phase: "ready", count: 1 });
});

test("a failure says which step failed, and Retry searches again", async () => {
  const failure = async (overrides: Partial<ChatFindOperations>): Promise<ChatFindFailure | null> => {
    const { model } = host({ m1: 1 }, overrides);
    model.setQuery("foo");
    await ready(model);
    expect(model.state().phase).toBe("error");
    expect(status(model)).toBe("Failed");
    return model.state().failure;
  };
  expect(await failure({ search: async () => Promise.reject(new Error("offline")) })).toBe("connection");
  expect(await failure({ reveal: async () => Promise.reject(new Error("no row")) })).toBe("reveal");
  expect(await failure({ search: async () => ({ epoch: "e2", locations: [{ itemID: "m1", count: 1 }] }) })).toBe("historyChanged");
  const flaky = { fail: true };
  const { model } = host({ m1: 1 }, {
    search: async () => {
      if (flaky.fail) throw new Error("offline");
      return { epoch: "e1", locations: [{ itemID: "m1", count: 1 }] };
    },
  });
  model.setQuery("foo");
  await ready(model);
  expect(model.state().failure).toBe("connection");
  flaky.fail = false;
  model.retry();
  await until(() => model.state().phase === "ready", "the retry");
  expect(model.state()).toMatchObject({ failure: null, selectedItemId: "m1", count: 1 });
});

test("the history changing under a result set fails the search; closing Find clears it", async () => {
  const { model, log } = host({ m1: 1 });
  model.setQuery("foo");
  await ready(model);
  model.updateHistory("e2", [{ id: "m1" }]);
  expect(model.state()).toMatchObject({ phase: "error", failure: "historyChanged", selectedItemId: null });
  model.close();
  expect(model.state()).toMatchObject({ open: false, phase: "idle", count: 0, failure: null });
  expect(log.at(-1)).toBe("clear");
  model.setQuery("   ");
  expect(model.state().phase).toBe("idle");
});

test("the status line reads each phase", () => {
  const base = { open: true, query: "foo", selectedItemId: null, occurrence: 0, count: 0, failure: null } as const;
  expect(chatFindStatus({ ...base, phase: "loading" })).toBe("Loading…");
  expect(chatFindStatus({ ...base, phase: "ready", count: 3, occurrence: 1 })).toBe("2 of 3");
  expect(chatFindStatus({ ...base, phase: "idle", query: "  " })).toBe("");
});
