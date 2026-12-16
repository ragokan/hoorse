import { expect, test } from "bun:test";
import { memoryStorage } from "../runtime/fixtures/storage.js";
import type { WorkRecord } from "./shared.js";
import { watchIndex } from "./watch-index.js";
import { syncWatchIndex } from "./writer.js";

const SESSION = "ses_1";

function record(...links: WorkRecord["links"]): WorkRecord {
  return { v: 1, sessionID: SESSION, rev: 1, links, needs: [] };
}

function link(ref: string, watch?: WorkRecord["links"][number]["watch"]) {
  return {
    ref,
    kind: "pr" as const,
    title: ref,
    added: 1,
    ...(watch === undefined ? {} : { watch }),
  };
}

test("a new or changed watch is written to the index with its kind and events", async () => {
  const storage = memoryStorage();
  const index = watchIndex({ storage });
  const before = record(link("acme/widget#1"));
  const after = record(link("acme/widget#1", ["checks", "review"]));
  const started = Date.now();
  await syncWatchIndex(storage, SESSION, before, after);
  const entries = await index.list();
  expect(entries).toHaveLength(1);
  expect(entries[0]).toMatchObject({
    sessionID: SESSION,
    ref: "acme/widget#1",
    kind: "pr",
    events: ["checks", "review"],
  });
  expect(entries[0]!.since).toBeGreaterThanOrEqual(started);

  // Replacing the events replaces the one entry.
  await syncWatchIndex(
    storage,
    SESSION,
    after,
    record(link("acme/widget#1", ["comment", "merge"])),
  );
  const replaced = await index.list();
  expect(replaced).toHaveLength(1);
  expect(replaced[0]!.events).toEqual(["comment", "merge"]);
});

test("an unchanged watch leaves its entry, including its since, alone", async () => {
  const storage = memoryStorage();
  const index = watchIndex({ storage });
  await index.set({
    sessionID: SESSION,
    ref: "acme/widget#1",
    kind: "pr",
    events: ["checks"],
    since: 12_345,
  });
  const linkWithWatch = link("acme/widget#1", ["checks"]);
  await syncWatchIndex(storage, SESSION, record(linkWithWatch), record(linkWithWatch));
  expect(await index.list()).toEqual([
    { sessionID: SESSION, ref: "acme/widget#1", kind: "pr", events: ["checks"], since: 12_345 },
  ]);
  // Re-linking without a watch keeps the record's watch, so the index stays in step too.
  await syncWatchIndex(
    storage,
    SESSION,
    record(link("acme/widget#1", ["checks"])),
    record(link("acme/widget#1", ["checks"]), link("acme/widget#2")),
  );
  expect(await index.list()).toHaveLength(1);
});

test("clearing a watch and unlinking a ref (or its nested links) remove their entries", async () => {
  const storage = memoryStorage();
  const index = watchIndex({ storage });
  const before = record(
    link("acme/widget#1", ["checks"]),
    { ...link("acme/widget#2", ["review"]), parent: "acme/widget#1" },
    { ...link("acme/widget#3", ["comment"]), parent: "acme/widget#2" },
    link("acme/widget#4", ["close"]),
    link("acme/widget#5"),
  );
  await syncWatchIndex(storage, SESSION, record(), before);
  expect((await index.list()).map((entry) => entry.ref)).toEqual([
    "acme/widget#1",
    "acme/widget#2",
    "acme/widget#3",
    "acme/widget#4",
  ]);

  // Unlinking #1 removes #1, #2 and #3 at any depth, and leaves #4's watch entry.
  const after = record(link("acme/widget#4", ["close"]), link("acme/widget#5"));
  await syncWatchIndex(storage, SESSION, before, after);
  expect(await index.list()).toEqual([
    {
      sessionID: SESSION,
      ref: "acme/widget#4",
      kind: "pr",
      events: ["close"],
      since: expect.any(Number),
    },
  ]);

  // Clearing the watch with [] removes the last entry.
  await syncWatchIndex(
    storage,
    SESSION,
    after,
    record(link("acme/widget#4"), link("acme/widget#5")),
  );
  expect(await index.list()).toEqual([]);
});

test("a batch that unlinks one watched ref and watches another reuses the slot", async () => {
  const storage = memoryStorage();
  const index = watchIndex({ storage });
  // Fill the host total with nine other sessions and ten entries of this one.
  for (let number = 1; number <= 100; number++) {
    const sessionID = number <= 90 ? `ses_other_${Math.floor((number - 1) / 10)}` : SESSION;
    await index.set({
      sessionID,
      ref: `acme/other#${number}`,
      kind: "pr",
      events: ["checks"],
      since: 1,
    });
  }
  const before = record(link("acme/other#91", ["checks"]));
  const after = record(link("acme/other#999", ["close"]));
  await syncWatchIndex(storage, SESSION, before, after);
  const entries = await index.list();
  expect(entries).toHaveLength(100);
  expect(entries.some((entry) => entry.ref === "acme/other#91")).toBe(false);
  expect(entries.find((entry) => entry.ref === "acme/other#999")?.events).toEqual(["close"]);
});

test("an index failure is logged and never thrown out of the sync", async () => {
  const base = memoryStorage();
  const failing = {
    ...base,
    async set(): Promise<never> {
      throw new Error("index unavailable");
    },
    async remove(): Promise<never> {
      throw new Error("index unavailable");
    },
  } as ReturnType<typeof memoryStorage>;
  await expect(
    syncWatchIndex(
      failing,
      SESSION,
      record(link("acme/widget#1", ["checks"])),
      record(link("acme/widget#1", ["review"])),
    ),
  ).resolves.toBeUndefined();

  // A watch past a limit is refused by the index, and the sync still settles.
  const full = memoryStorage();
  for (let number = 1; number <= 10; number++)
    await watchIndex({ storage: full }).set({
      sessionID: "ses_other",
      ref: `acme/other#${number}`,
      kind: "pr",
      events: ["checks"],
      since: 1,
    });
  await expect(
    syncWatchIndex(full, SESSION, record(), record(link("acme/widget#1", ["checks"]))),
  ).resolves.toBeUndefined();
});
