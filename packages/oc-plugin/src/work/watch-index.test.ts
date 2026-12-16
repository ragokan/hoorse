import { expect, test } from "bun:test";
import { memoryStorage } from "../runtime/fixtures/storage.js";
import { WorkError } from "./ops.js";
import { WATCH, type LinkKind, type WatchEvent } from "./shared.js";
import { WATCH_PREFIX, watchIndex, type WatchEntry } from "./watch-index.js";

function entry(
  sessionID: string,
  ref: string,
  over: Partial<{ kind: LinkKind; events: WatchEvent[]; since: number }> = {},
): WatchEntry {
  return {
    sessionID,
    ref,
    kind: over.kind ?? "pr",
    events: over.events ?? ["checks", "review"],
    since: over.since ?? 1_700_000_000_000,
  };
}

function keys(storage: ReturnType<typeof memoryStorage>) {
  return storage
    .scan({ prefix: WATCH_PREFIX })
    .then((page) => page.entries.map((item) => item.key));
}

test("set stores one entry per session and ref under the prefix with a safe key", async () => {
  const storage = memoryStorage();
  const index = watchIndex({ storage });
  await index.set(entry("ses_1", "Acme/Widget#12", { since: 100, events: ["comment", "checks"] }));
  await index.set(
    entry("ses_1", "Acme/Widget#13", { kind: "issue", events: ["comment"], since: 50 }),
  );
  expect(await index.list()).toEqual([
    {
      sessionID: "ses_1",
      ref: "Acme/Widget#12",
      kind: "pr",
      events: ["checks", "comment"],
      since: 100,
    },
    { sessionID: "ses_1", ref: "Acme/Widget#13", kind: "issue", events: ["comment"], since: 50 },
  ]);
  const storedKeys = await keys(storage);
  expect(storedKeys).toHaveLength(2);
  for (const key of storedKeys) {
    expect(key.startsWith(WATCH_PREFIX)).toBe(true);
    const rest = key.slice(WATCH_PREFIX.length);
    expect(rest).not.toContain("#");
    expect(rest.split("/")).toHaveLength(2);
    expect(rest).toMatch(/^[A-Za-z0-9%._~()'!*-]+\/[A-Za-z0-9%._~()'!*-]+$/);
  }
});

test("set replaces the same session and ref case-insensitively, deduplicating and ordering events", async () => {
  const storage = memoryStorage();
  const index = watchIndex({ storage });
  await index.set(entry("ses_1", "acme/widget#12", { events: ["comment", "checks", "comment"] }));
  await index.set(
    entry("ses_1", "Acme/Widget#12", { events: ["close", "checks", "review"], since: 200 }),
  );
  expect(await index.list()).toEqual([
    {
      sessionID: "ses_1",
      ref: "Acme/Widget#12",
      kind: "pr",
      events: ["checks", "review", "close"],
      since: 200,
    },
  ]);
  expect(await keys(storage)).toHaveLength(1);
});

test("set refuses a new entry at the per-session limit, but replacing an existing one still works", async () => {
  const storage = memoryStorage();
  const index = watchIndex({ storage });
  for (let number = 1; number <= WATCH.perSession; number++)
    await index.set(entry("ses_1", `acme/widget#${number}`));
  expect(await index.list()).toHaveLength(WATCH.perSession);
  let refused: unknown;
  try {
    await index.set(entry("ses_1", "acme/widget#999"));
  } catch (error) {
    refused = error;
  }
  expect(refused).toBeInstanceOf(WorkError);
  expect((refused as WorkError).code).toBe("work_limit");
  expect((refused as WorkError).message).toBe(
    `A session can watch at most ${WATCH.perSession} items`,
  );
  expect(await index.list()).toHaveLength(WATCH.perSession);

  await index.set(entry("ses_1", "acme/widget#1", { events: ["close"] }));
  expect((await index.list()).find((item) => item.ref === "acme/widget#1")?.events).toEqual([
    "close",
  ]);
  // Another session has its own allowance.
  await index.set(entry("ses_2", "acme/widget#1"));
  expect(await index.list()).toHaveLength(WATCH.perSession + 1);
  // Removing an entry frees its slot.
  await index.remove("ses_1", "acme/widget#2");
  await index.set(entry("ses_1", "acme/widget#999"));
  expect(await index.list()).toHaveLength(WATCH.perSession + 1);
});

test("set refuses a new entry at the host total, while replacing an existing one still works", async () => {
  const storage = memoryStorage();
  const index = watchIndex({ storage });
  const sessions = WATCH.total / WATCH.perSession;
  for (let session = 0; session < sessions; session++)
    for (let number = 1; number <= WATCH.perSession; number++)
      await index.set(entry(`ses_${session}`, `acme/widget#${number}`));
  expect(await index.list()).toHaveLength(WATCH.total);
  let refused: unknown;
  try {
    await index.set(entry("ses_extra", "acme/widget#1"));
  } catch (error) {
    refused = error;
  }
  expect(refused).toBeInstanceOf(WorkError);
  expect((refused as WorkError).code).toBe("work_limit");
  expect((refused as WorkError).message).toBe(
    `At most ${WATCH.total} items can be watched on this host`,
  );
  expect(await index.list()).toHaveLength(WATCH.total);

  await index.set(entry("ses_0", "acme/widget#1", { events: ["close"] }));
  expect((await index.list()).find((item) => item.ref === "acme/widget#1")?.events).toEqual([
    "close",
  ]);
  await index.removeSession("ses_0");
  expect(await index.list()).toHaveLength(WATCH.total - WATCH.perSession);
  await index.set(entry("ses_extra", "acme/widget#1"));
  expect(await index.list()).toHaveLength(WATCH.total - WATCH.perSession + 1);
});

test("remove drops one entry case-insensitively and removeSession drops every entry of one session", async () => {
  const storage = memoryStorage();
  const index = watchIndex({ storage });
  await index.set(entry("ses_1", "acme/widget#1"));
  await index.set(entry("ses_1", "acme/widget#2"));
  await index.set(entry("ses_2", "acme/widget#1"));
  await index.set(entry("ses_10", "acme/widget#1"));

  await index.remove("ses_1", "ACME/Widget#1");
  await index.remove("ses_1", "acme/widget#404");
  expect((await index.list()).map((item) => `${item.sessionID} ${item.ref}`)).toEqual([
    "ses_1 acme/widget#2",
    "ses_10 acme/widget#1",
    "ses_2 acme/widget#1",
  ]);

  await index.removeSession("ses_1");
  expect((await index.list()).map((item) => `${item.sessionID} ${item.ref}`)).toEqual([
    "ses_10 acme/widget#1",
    "ses_2 acme/widget#1",
  ]);
  await index.removeSession("ses_missing");
  expect(await index.list()).toHaveLength(2);
});

test("an empty watch removes the entry, and list skips entries that do not parse", async () => {
  const storage = memoryStorage();
  const index = watchIndex({ storage });
  await index.set(entry("ses_1", "acme/widget#1"));
  await index.set(entry("ses_1", "acme/widget#1", { events: [] }));
  expect(await index.list()).toEqual([]);
  await index.set(entry("ses_1", "acme/widget#2"));

  const validKey = `${WATCH_PREFIX}ses_1/${encodeURIComponent("acme/widget#2")}`;
  await storage.set(`${WATCH_PREFIX}broken-1`, { nope: true });
  await storage.set(`${WATCH_PREFIX}broken-2`, {
    sessionID: "ses_3",
    ref: "acme/widget#3",
    kind: "pr",
    events: ["not-an-event"],
    since: 1,
  });
  await storage.set(`${WATCH_PREFIX}broken-3`, {
    sessionID: "ses_3",
    ref: "acme/widget#3",
    kind: "issue",
    events: ["checks"],
    since: 1,
  });
  expect(await index.list()).toEqual([
    {
      sessionID: "ses_1",
      ref: "acme/widget#2",
      kind: "pr",
      events: ["checks", "review"],
      since: 1_700_000_000_000,
    },
  ]);
  expect(validKey).toContain("acme%2Fwidget%232");
});

test("set rejects an entry without a valid kind", async () => {
  const storage = memoryStorage();
  const index = watchIndex({ storage });
  let refused: unknown;
  try {
    await index.set({ ...entry("ses_1", "acme/widget#1"), kind: "discussion" as LinkKind });
  } catch (error) {
    refused = error;
  }
  expect(refused).toBeInstanceOf(WorkError);
  expect((refused as WorkError).code).toBe("work_invalid");
  expect(await index.list()).toEqual([]);
});
