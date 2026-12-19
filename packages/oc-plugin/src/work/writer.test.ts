import { expect, test } from "bun:test";
import { makeClient } from "../runtime/own-service.js";
import { memoryStorage } from "../runtime/fixtures/storage.js";
import { WorkError } from "./ops.js";
import { type WorkOp, type WorkRecord } from "./shared.js";
import { watchIndex } from "./watch-index.js";
import {
  removeWatchEntries,
  reserveWatchEntries,
  workMetadata,
  writeSessionWork,
} from "./writer.js";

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

function sessionWith(before?: WorkRecord): Parameters<typeof writeSessionWork>[1] {
  return {
    id: SESSION,
    projectID: "project",
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    location: { directory: "/tmp" },
    time: { created: 1, updated: 1 },
    metadata: before ? workMetadata({}, before) : {},
  };
}

function fakeClient(events: string[]) {
  let updates = 0;
  const client = makeClient({ url: "http://localhost" });
  client.session.update = async () => {
    updates++;
    events.push("update");
  };
  return { client, updates: () => updates };
}

test("reserveWatchEntries sets new or changed watches with their kind, events and since", async () => {
  const storage = memoryStorage();
  const index = watchIndex({ storage });
  const before = record(link("acme/widget#1"));
  const after = record(link("acme/widget#1", ["checks", "review"]));
  const started = Date.now();
  await reserveWatchEntries(storage, SESSION, before, after);
  const entries = await index.list();
  expect(entries).toHaveLength(1);
  expect(entries[0]).toMatchObject({
    sessionID: SESSION,
    ref: "acme/widget#1",
    kind: "pr",
    events: ["checks", "review"],
  });
  expect(entries[0].since).toBeGreaterThanOrEqual(started);

  // Replacing the events replaces the one entry.
  await reserveWatchEntries(
    storage,
    SESSION,
    after,
    record(link("acme/widget#1", ["comment", "merge"])),
  );
  const replaced = await index.list();
  expect(replaced).toHaveLength(1);
  expect(replaced[0].events).toEqual(["comment", "merge"]);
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
  await reserveWatchEntries(storage, SESSION, record(linkWithWatch), record(linkWithWatch));
  expect(await index.list()).toEqual([
    { sessionID: SESSION, ref: "acme/widget#1", kind: "pr", events: ["checks"], since: 12_345 },
  ]);
  // Re-linking without a watch keeps the record's watch, so the index stays in step too.
  await reserveWatchEntries(
    storage,
    SESSION,
    record(link("acme/widget#1", ["checks"])),
    record(link("acme/widget#1", ["checks"]), link("acme/widget#2")),
  );
  expect(await index.list()).toHaveLength(1);
});

test("reserveWatchEntries throws on a failed set and refuses new watches past the limits", async () => {
  const failing = {
    ...memoryStorage(),
    async set(): Promise<never> {
      throw new Error("index unavailable");
    },
  } as ReturnType<typeof memoryStorage>;
  await expect(
    reserveWatchEntries(failing, SESSION, record(), record(link("acme/widget#1", ["checks"]))),
  ).rejects.toThrow("index unavailable");

  // Fill the host total: nine other sessions and ten entries of this one.
  const full = memoryStorage();
  const index = watchIndex({ storage: full });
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
  expect(await index.list()).toHaveLength(100);

  // This session already watches ten: a new watch is refused by the per-session limit.
  await expect(
    reserveWatchEntries(full, SESSION, record(), record(link("acme/widget#1", ["checks"]))),
  ).rejects.toMatchObject({
    code: "work_limit",
    message: "A session can watch at most 10 items",
  });
  // Another session with room is refused by the host total.
  let refused: unknown;
  try {
    await reserveWatchEntries(full, "ses_new", record(), record(link("acme/widget#1", ["checks"])));
  } catch (error) {
    refused = error;
  }
  expect(refused).toBeInstanceOf(WorkError);
  if (!(refused instanceof WorkError)) throw refused;
  expect(refused.code).toBe("work_limit");
  expect(refused.message).toBe("At most 100 items can be watched on this host");
  expect(await index.list()).toHaveLength(100);

  // Re-linking a ref that already has an entry replaces it at the full total.
  await reserveWatchEntries(
    full,
    SESSION,
    record(link("acme/other#91", ["checks"])),
    record(link("acme/other#91", ["review", "close"])),
  );
  const entries = await index.list();
  expect(entries).toHaveLength(100);
  expect(entries.find((entry) => entry.ref === "acme/other#91")?.events).toEqual([
    "review",
    "close",
  ]);
});

test("removeWatchEntries removes cleared, unlinked and nested watches after a write, logging failures", async () => {
  const storage = memoryStorage();
  const index = watchIndex({ storage });
  const before = record(
    link("acme/widget#1", ["checks"]),
    { ...link("acme/widget#2", ["review"]), parent: "acme/widget#1" },
    { ...link("acme/widget#3", ["comment"]), parent: "acme/widget#2" },
    link("acme/widget#4", ["close"]),
    link("acme/widget#5"),
  );
  await reserveWatchEntries(storage, SESSION, record(), before);
  expect((await index.list()).map((entry) => entry.ref)).toEqual([
    "acme/widget#1",
    "acme/widget#2",
    "acme/widget#3",
    "acme/widget#4",
  ]);

  // Unlinking #1 removes #1, #2 and #3 at any depth, and leaves #4's watch entry.
  const after = record(link("acme/widget#4", ["close"]), link("acme/widget#5"));
  await removeWatchEntries(storage, SESSION, before, after);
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
  await removeWatchEntries(
    storage,
    SESSION,
    after,
    record(link("acme/widget#4"), link("acme/widget#5")),
  );
  expect(await index.list()).toEqual([]);

  // A failing removal is logged and never thrown.
  const base = memoryStorage();
  const failingRemove = {
    ...base,
    async remove(): Promise<never> {
      throw new Error("remove unavailable");
    },
  } as ReturnType<typeof memoryStorage>;
  await watchIndex({ storage: failingRemove }).set({
    sessionID: SESSION,
    ref: "acme/widget#1",
    kind: "pr",
    events: ["checks"],
    since: 1,
  });
  await expect(
    removeWatchEntries(failingRemove, SESSION, record(link("acme/widget#1", ["checks"])), record()),
  ).resolves.toBeUndefined();
  expect(await watchIndex({ storage: base }).list()).toHaveLength(1);
});

test("writeSessionWork reserves sets before the metadata write and removals after it", async () => {
  const base = memoryStorage();
  const events: string[] = [];
  const storage = {
    ...base,
    async set(key: string, value: Parameters<typeof base.set>[1]) {
      events.push(key.includes("acme%2Fwidget%232") ? "set:new" : "set");
      return base.set(key, value);
    },
    async remove(key: string) {
      events.push(key.includes("acme%2Fwidget%231") ? "remove:old" : "remove");
      return base.remove(key);
    },
  } as ReturnType<typeof memoryStorage>;
  const before = record(link("acme/widget#1", ["checks"]));
  await reserveWatchEntries(storage, SESSION, record(), before);
  events.length = 0;

  const { client, updates } = fakeClient(events);
  const ops: WorkOp[] = [
    { op: "work.unlink", ref: "acme/widget#1" },
    {
      op: "work.link",
      link: { ref: "acme/widget#2", kind: "pr", title: "Two", watch: ["review"] },
    },
  ];
  const written = await writeSessionWork(
    client,
    sessionWith(before),
    ops,
    new AbortController().signal,
    storage,
  );
  expect(updates()).toBe(1);
  expect(events).toEqual(["set:new", "update", "remove:old"]);
  expect(written.after.links.map((entry) => entry.ref)).toEqual(["acme/widget#2"]);
  expect((await watchIndex({ storage }).list()).map((entry) => entry.ref)).toEqual([
    "acme/widget#2",
  ]);
});

test("writeSessionWork writes nothing when the index set throws or refuses past the total", async () => {
  const events: string[] = [];
  const throwing = {
    ...memoryStorage(),
    async set(): Promise<never> {
      throw new Error("index unavailable");
    },
  } as ReturnType<typeof memoryStorage>;
  const linkOp: WorkOp[] = [
    {
      op: "work.link",
      link: { ref: "acme/widget#1", kind: "pr", title: "One", watch: ["checks"] },
    },
  ];
  const throwingClient = fakeClient(events);
  await expect(
    writeSessionWork(
      throwingClient.client,
      sessionWith(),
      linkOp,
      new AbortController().signal,
      throwing,
    ),
  ).rejects.toThrow("index unavailable");
  expect(throwingClient.updates()).toBe(0);

  // A full host total refuses the write with work_limit before metadata is touched.
  const full = memoryStorage();
  for (let number = 1; number <= 100; number++)
    await watchIndex({ storage: full }).set({
      sessionID: `ses_other_${Math.floor((number - 1) / 10)}`,
      ref: `acme/other#${number}`,
      kind: "pr",
      events: ["checks"],
      since: 1,
    });
  const fullClient = fakeClient(events);
  let refused: unknown;
  try {
    await writeSessionWork(
      fullClient.client,
      sessionWith(),
      linkOp,
      new AbortController().signal,
      full,
    );
  } catch (error) {
    refused = error;
  }
  expect(refused).toBeInstanceOf(WorkError);
  if (!(refused instanceof WorkError)) throw refused;
  expect(refused.code).toBe("work_limit");
  expect(refused.message).toBe("At most 100 items can be watched on this host");
  expect(fullClient.updates()).toBe(0);
  expect(await watchIndex({ storage: full }).list()).toHaveLength(100);
});

test("writeSessionWork still succeeds when a removal after the write fails", async () => {
  const base = memoryStorage();
  const before = record(link("acme/widget#1", ["checks"]));
  await reserveWatchEntries(base, SESSION, record(), before);
  const failingRemove = {
    ...base,
    async remove(): Promise<never> {
      throw new Error("remove unavailable");
    },
  } as ReturnType<typeof memoryStorage>;
  const events: string[] = [];
  const { client, updates } = fakeClient(events);
  const written = await writeSessionWork(
    client,
    sessionWith(before),
    [{ op: "work.unlink", ref: "acme/widget#1" }],
    new AbortController().signal,
    failingRemove,
  );
  expect(updates()).toBe(1);
  expect(written.after.links).toEqual([]);
  // The stale entry stays for the poller's next reconcile.
  expect(await watchIndex({ storage: base }).list()).toHaveLength(1);
});

test("a tolerant write writes the ops that apply once, and reports the ones that were refused", async () => {
  const events: string[] = [];
  const { client, updates } = fakeClient(events);
  const ops: WorkOp[] = [
    { op: "work.link", link: { ref: "acme/widget#1", kind: "pr", title: "One" } },
    {
      op: "work.link",
      link: { ref: "acme/widget#2", kind: "pr", title: "Two", parent: "acme/other#9" },
    },
  ];
  const written = await writeSessionWork(
    client,
    sessionWith(),
    ops,
    new AbortController().signal,
    undefined,
    true,
  );
  expect(updates()).toBe(1);
  expect(written.after.links.map((entry) => entry.ref)).toEqual(["acme/widget#1"]);
  expect(written.after.rev).toBe(1);
  expect(written.refused?.map((error) => error?.message)).toEqual([
    undefined,
    "Link the parent first",
  ]);
  // The strict write refuses the whole call, as before.
  const strict = fakeClient([]);
  await expect(
    writeSessionWork(strict.client, sessionWith(), ops, new AbortController().signal),
  ).rejects.toThrow("Link the parent first");
  expect(strict.updates()).toBe(0);

  // Every op refused is a no-op: nothing is written, and the refusals are still reported.
  const none = fakeClient([]);
  const refusedOnly = await writeSessionWork(
    none.client,
    sessionWith(),
    [ops[1]],
    new AbortController().signal,
    undefined,
    true,
  );
  expect(none.updates()).toBe(0);
  expect(refusedOnly.refused?.map((error) => error?.message)).toEqual(["Link the parent first"]);
});
