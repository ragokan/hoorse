import { describe, expect, test } from "nsh/test";
import type { SessionInfo } from "../types";
import { createTailStore, sweepTails, TAIL_AGE_MS, TAIL_CHARS, TAIL_ENTRIES, TAIL_ENTRY_CHARS, type CachedSession } from "./tail-store";
import { memoryTailStorage, deviceTailStorage, PHONE_TAIL_CHARS } from "./tail-storage";
import { createFixtureCore, fixtureIds, fixtureTransport, FakeLink } from "../fixtures";
import { testSession, until } from "../fixtures/test-helpers";
import { createCore } from "../core";
import { HostStore } from "../stores/host-store";
import type { HostEntry } from "../hosts/registry";
import { boundReplica, createReplicaStore, REPLICA_CATALOG, REPLICA_CHARS, sweepReplicas, type CachedReplica } from "./replica-store";
import { createKeptStore, KEPT_CHARS, KEPT_ENTRIES, KEPT_TOTAL_CHARS, sweepKept } from "./kept-store";
import { CACHE_BUDGET_CHARS, hostShare, KEPT_SHARE, PAGES_SHARE, REPLICA_SHARE } from "./tail-storage";

describe("tail store", () => {
  function info(id: string, updated: number): SessionInfo {
    return {
      id,
      projectID: "project",
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      time: { created: 1, updated },
      location: { directory: "/project" },
    } as unknown as SessionInfo;
  }
  function page(id: string, updated: number, text = "Hello"): CachedSession {
    return {
      info: info(id, updated),
      messages: [{ type: "user", id: `msg_${id}`, text, time: { created: 1 } } as unknown as CachedSession["messages"][number]],
      inbox: [],
      hasOlder: false,
    };
  }
  // One fresh device store per case, counting its writes.
  function device() {
    const storage = memoryTailStorage();
    const writes: string[][] = [];
    const setMany = storage.setMany;
    storage.setMany = (values) => {
      writes.push(Object.keys(values));
      return setMany(values);
    };
    return { storage, writes };
  }
  const keys = async (storage: { getAllKeys(): Promise<readonly string[]> }) => [...(await storage.getAllKeys())].sort();

  describe("stored chat pages", () => {
    test("answers a page from the device only at the catalog's time.updated", async () => {
      const { storage } = device();
      await createTailStore({ storage, key: "h" }).put([page("a", 10)]);
      const reopened = createTailStore({ storage, key: "h" });
      expect(await reopened.get("a", 10)).toEqual(page("a", 10));
      expect(await reopened.get("a", 11)).toBe(null);
      expect(reopened.stored("a")).toBe(10);
    });

    test("never replaces a newer page, and does not write an unchanged one again", async () => {
      const { storage, writes } = device();
      const store = createTailStore({ storage, key: "h" });
      await store.put([page("a", 20, "New")]);
      await store.put([page("a", 10, "Old"), page("a", 20, "New")]);
      expect(writes).toHaveLength(1);
      expect((await store.get("a", 20))?.messages).toEqual(page("a", 20, "New").messages);
      // A reply that grew without moving time.updated is written again.
      await store.put([page("a", 20, "New, longer")]);
      expect(writes).toHaveLength(2);
    });

    test("stores no empty page and no page over the entry limit", async () => {
      const { storage } = device();
      const store = createTailStore({ storage, key: "h" });
      await store.put([{ ...page("empty", 1), messages: [] }, page("huge", 1, "x".repeat(TAIL_ENTRY_CHARS))]);
      expect(await keys(storage)).toEqual([]);
    });

    test("evicts the least recently used past the count, the age and the size, and keeps other hosts", async () => {
      let clock = 0;
      const now = () => clock;
      const { storage } = device();
      const store = createTailStore({ storage, key: "h", now });
      const other = createTailStore({ storage, key: "o", now });
      await other.put([page("x", 1)]);
      for (let index = 0; index <= TAIL_ENTRIES; index++) {
        clock = index + 1;
        await store.put([page(`s${index}`, 1)]);
      }
      expect(store.stored("s0")).toBe(undefined);
      expect(await storage.getItem("opencode-tails:h:tail:s0")).toBe(null);
      // Reading a page makes it the most recently used.
      expect(await store.get("s1", 1)).not.toBe(null);
      clock += 1;
      await store.put([page("next", 1)]);
      expect(store.stored("s1")).toBe(1);
      expect(store.stored("s2")).toBe(undefined);

      clock += TAIL_AGE_MS + 1;
      await store.put([page("fresh", 1)]);
      expect(store.stored("s1")).toBe(undefined);
      expect(store.stored("fresh")).toBe(1);

      const large = Math.floor(TAIL_ENTRY_CHARS * 0.95);
      const fit = Math.floor(TAIL_CHARS / large);
      for (let index = 0; index <= fit; index++) {
        clock += 1;
        await store.put([page(`large${index}`, 1, "x".repeat(large))]);
      }
      expect(store.stored("fresh")).toBe(undefined);
      expect(store.stored("large0")).toBe(undefined);
      expect(store.stored(`large${fit}`)).toBe(1);
      expect(await other.get("x", 1)).not.toBe(null);
    });

    test("keeps the 20 chats a host used last, and opening one counts as using it", async () => {
      const { storage } = device();
      let clock = 0;
      const store = createTailStore({ storage, key: "h", now: () => ++clock });
      for (let index = 0; index < 25; index++) await store.put([page(`s${index}`, 1)]);
      const stored = (ids: number[]) => ids.map((index) => store.stored(`s${index}`));
      expect(stored([0, 4])).toEqual([undefined, undefined]);
      expect(stored([5, 24])).toEqual([1, 1]);
      expect((await keys(storage)).filter((key) => key.includes(":tail:"))).toHaveLength(20);
      expect(await store.get("s5", 1)).not.toBe(null);
      await store.put([page("s25", 1)]);
      expect(stored([5, 6])).toEqual([1, undefined]);
    });

    test("a preload takes only free slots or other preloaded pages, never an opened chat's, and opening a page makes it an opened chat's", async () => {
      const { storage } = device();
      let clock = 0;
      const store = createTailStore({ storage, key: "h", now: () => ++clock });
      const stored = (of: { stored: (id: string) => number | undefined }, prefix: string, count: number) =>
        Array.from({ length: count }, (_, index) => of.stored(`${prefix}${index}`));
      for (let index = 0; index < 12; index++) await store.put([page(`o${index}`, 1)]);
      for (let index = 0; index < 12; index++) await store.put([page(`p${index}`, 1)], true);
      // 24 pages for 20 slots: the oldest preloaded go, though the opened chats were used before them.
      expect(stored(store, "o", 12)).toEqual(Array(12).fill(1));
      expect(stored(store, "p", 12)).toEqual([...Array(4).fill(undefined), ...Array(8).fill(1)]);
      // An opened chat's save takes the place of a preloaded page, not of another opened chat's.
      await store.put([page("o12", 1)]);
      expect(stored(store, "o", 13)).toEqual(Array(13).fill(1));
      expect(store.stored("p4")).toBe(undefined);
      // Opened, a page stays through any number of preloads, also in the next run of the app.
      expect(await store.get("p5", 1)).not.toBe(null);
      await store.drop([]);
      for (let index = 0; index < 10; index++) await store.put([page(`q${index}`, 1)], true);
      const next = createTailStore({ storage, key: "h", now: () => ++clock });
      await next.put([page("r", 1)], true);
      expect(stored(next, "o", 13)).toEqual(Array(13).fill(1));
      expect(next.stored("p5")).toBe(1);
      expect(next.room()).toBe(TAIL_ENTRIES - 14);
    });

    test("a preload keeps no page when opened chats hold every slot", async () => {
      const { storage } = device();
      const store = createTailStore({ storage, key: "h" });
      for (let index = 0; index < TAIL_ENTRIES; index++) await store.put([page(`o${index}`, 1)]);
      await store.put([page("p", 1)], true);
      expect(store.stored("p")).toBe(undefined);
      expect(store.stored("o0")).toBe(1);
      expect(store.room()).toBe(0);
      expect((await keys(storage)).filter((key) => key.includes(":tail:"))).toHaveLength(TAIL_ENTRIES);
    });

    test("a smaller budget (a phone's) evicts by size first", async () => {
      const { storage } = device();
      let clock = 0;
      const store = createTailStore({ storage, key: "h", chars: 3000, now: () => ++clock });
      await store.put([page("a", 1, "x".repeat(1200))]);
      await store.put([page("b", 1, "x".repeat(1200))]);
      await store.put([page("c", 1, "x".repeat(1200))]);
      expect(["a", "b", "c"].map((id) => store.stored(id))).toEqual([undefined, 1, 1]);
    });

    test("drops pages the catalog no longer lists or lists as updated since, and keeps newer ones", async () => {
      const { storage } = device();
      const store = createTailStore({ storage, key: "h" });
      await store.put([page("same", 5), page("moved", 5), page("gone", 5), page("ahead", 9)]);
      await store.prune([info("same", 5), info("moved", 6), info("ahead", 8)]);
      expect(["same", "moved", "gone", "ahead"].map((id) => store.stored(id))).toEqual([5, undefined, undefined, 9]);
      expect(await keys(storage)).toEqual(["opencode-tails:h:index", "opencode-tails:h:tail:ahead", "opencode-tails:h:tail:same"]);
      await store.drop(["same"]);
      expect(await store.get("same", 5)).toBe(null);
    });

    test("skips an unreadable page, removes pages no index names, and starts over from another format", async () => {
      const { storage } = device();
      const store = createTailStore({ storage, key: "h" });
      await store.put([page("a", 1), page("b", 1)]);
      storage.values.set("opencode-tails:h:tail:a", "{");
      expect(await store.get("a", 1)).toBe(null);
      expect(store.stored("a")).toBe(undefined);

      // A page no index names, as an interrupted write leaves it, goes when the store opens.
      storage.values.set("opencode-tails:h:tail:stray", JSON.stringify(page("stray", 1)));
      const reopened = createTailStore({ storage, key: "h" });
      expect(await reopened.get("b", 1)).not.toBe(null);
      expect(await storage.getItem("opencode-tails:h:tail:stray")).toBe(null);

      storage.values.set("opencode-tails:h:index", JSON.stringify({ format: 0, entries: {} }));
      storage.values.set("opencode-tails:o:index", "kept");
      const next = createTailStore({ storage, key: "h" });
      expect(await next.get("b", 1)).toBe(null);
      expect(await keys(storage)).toEqual(["opencode-tails:o:index"]);
    });

    test("clears the pages of the previous format when the store opens", async () => {
      const { storage } = device();
      await createTailStore({ storage, key: "h" }).put([page("a", 1)]);
      const index = JSON.parse((await storage.getItem("opencode-tails:h:index")) ?? "null");
      storage.values.set("opencode-tails:h:index", JSON.stringify({ ...index, format: "1:nsh" }));
      const store = createTailStore({ storage, key: "h" });
      expect(await store.get("a", 1)).toBe(null);
      expect(await keys(storage)).toEqual([]);
    });

    test("starts over from an index whose entries are a list, and finds pages written after it", async () => {
      const { storage } = device();
      await createTailStore({ storage, key: "h" }).put([page("a", 1)]);
      const index = JSON.parse((await storage.getItem("opencode-tails:h:index")) ?? "null");
      storage.values.set("opencode-tails:h:index", JSON.stringify({ ...index, entries: [] }));
      const store = createTailStore({ storage, key: "h" });
      expect(await store.get("a", 1)).toBe(null);
      await store.put([page("b", 2)]);
      expect(await createTailStore({ storage, key: "h" }).get("b", 2)).toEqual(page("b", 2));
    });

    test("clears only its own host, and the sweep removes hosts no longer saved", async () => {
      const { storage } = device();
      const store = createTailStore({ storage, key: "h" });
      await store.put([page("a", 1)]);
      await createTailStore({ storage, key: "o" }).put([page("b", 1)]);
      await createTailStore({ storage, key: "gone" }).put([page("c", 1)]);
      await store.clear();
      expect(store.stored("a")).toBe(undefined);
      expect((await keys(storage)).some((key) => key.startsWith("opencode-tails:h:"))).toBe(false);
      await sweepTails(storage, () => ["h", "o"]);
      expect(await keys(storage)).toEqual(["opencode-tails:o:index", "opencode-tails:o:tail:b"]);
    });
  });
});

describe("replica store", () => {
  const tick = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));

  test("save, load and clear round-trip one host's replica; another host's is untouched", async () => {
    const storage = memoryTailStorage();
    const store = createReplicaStore(storage, "h");
    const other = createReplicaStore(storage, "o");
    const replica: CachedReplica = {
      catalog: [testSession("ses_1")],
      pending: { ses_1: { permissions: [], forms: [] } },
    };
    await store.save(replica);
    await other.save({ catalog: [], pending: {} });
    expect((await store.load())?.catalog.map((session) => session.id)).toEqual(["ses_1"]);
    await store.clear();
    expect(await store.load()).toBeNull();
    expect(await other.load()).toEqual({ catalog: [], pending: {} });
  });

  test("the save time round-trips; an envelope without one loads without it, a malformed one is dropped", async () => {
    const storage = memoryTailStorage();
    const store = createReplicaStore(storage, "h");
    await store.save({ catalog: [testSession("ses_1")], pending: {}, at: 1_700_000_000_000 });
    expect((await store.load())?.at).toBe(1_700_000_000_000);
    await store.save({ catalog: [testSession("ses_1")], pending: {} });
    expect((await store.load())?.at).toBeUndefined();
    const key = [...storage.values.keys()].find((name) => name.startsWith("opencode-replica:h:"))!;
    storage.values.set(key, storage.values.get(key)!.replace(/^\{/, '{"at":"yesterday",'));
    expect(await store.load()).toBeNull();
  });

  test("boundReplica keeps at most the catalog cap and only pending for named chats", () => {
    const catalog = Array.from({ length: REPLICA_CATALOG + 50 }, (_, index) => ({
      id: `ses_${index}`,
      location: { directory: "/work" },
      time: { created: index, updated: index },
    })) as unknown as CachedReplica["catalog"];
    const text = boundReplica({
      catalog,
      pending: {
        ses_0: { permissions: [], forms: [] },
        ses_gone: { permissions: [], forms: [] },
      },
    });
    const parsed = JSON.parse(text) as { catalog: unknown[]; pending: Record<string, unknown> };
    expect(parsed.catalog.length).toBe(REPLICA_CATALOG);
    expect(Object.keys(parsed.pending)).toEqual(["ses_0"]);
  });

  test("the persisted replica omits permission metadata and form defaults", async () => {
    const storage = memoryTailStorage();
    const store = createReplicaStore(storage, "h");
    const permission = { id: "perm", sessionID: "ses_1", action: "edit", resources: ["src/app.ts"], metadata: { patch: "private diff" } };
    const field = { type: "string", key: "branch", title: "Branch", default: "private value" } as const;
    await store.save({
      catalog: [testSession("ses_1")],
      pending: {
        ses_1: { permissions: [permission], forms: [{ id: "form", sessionID: "ses_1", title: "Choose", fields: [field] }] },
      },
    });
    const stored = storage.values.get("opencode-replica:h:data")!;
    expect(stored).not.toContain("metadata");
    expect(stored).not.toContain("private value");
    const pending = (await store.load())?.pending.ses_1;
    expect(pending?.permissions[0]).toMatchObject({ id: "perm", action: "edit", resources: ["src/app.ts"] });
    expect(pending?.forms[0]?.fields[0]).toEqual({ type: "string", key: "branch", title: "Branch" });
    expect(permission.metadata.patch).toBe("private diff");
    expect(field.default).toBe("private value");
  });

  test("sweepReplicas removes replicas of hosts no longer saved", async () => {
    const storage = memoryTailStorage();
    await createReplicaStore(storage, "gone").save({ catalog: [], pending: {} });
    await createReplicaStore(storage, "kept").save({ catalog: [], pending: {} });
    await sweepReplicas(storage, () => ["kept"]);
    expect(await createReplicaStore(storage, "gone").load()).toBeNull();
    expect(await createReplicaStore(storage, "kept").load()).not.toBeNull();
  });

  test("discard corrupt, older and malformed replicas instead of seeding part of them", async () => {
    const storage = memoryTailStorage();
    const store = createReplicaStore(storage, "h");
    const key = "opencode-replica:h:data";
    const info = testSession("ses_1");
    const current = JSON.parse(boundReplica({ catalog: [info], pending: {} }));
    for (const raw of [
      "{",
      JSON.stringify({ catalog: [info], pending: {} }),
      JSON.stringify({ ...current, v: -1 }),
      JSON.stringify({ ...current, catalog: [{ ...info, projectID: [] }] }),
      JSON.stringify({ ...current, pending: { ses_1: { permissions: [null], forms: [] } } }),
      JSON.stringify({
        ...current,
        pending: {
          ses_1: { permissions: [], forms: [{ id: "form", sessionID: "ses_1", title: "Choose", fields: [{ type: "multiselect", key: "q", options: [null] }] }] },
        },
      }),
    ]) {
      await storage.setMany({ [key]: raw });
      expect(await store.load()).toBeNull();
    }
  });

  test("a Storage-backed replica leaves room for chat pages and settings on phones", async () => {
    const budgets = deviceTailStorage(null, "ios")!;
    const storage = memoryTailStorage();
    const store = createReplicaStore(storage, "phone", budgets.replicaChars);
    await store.save({
      catalog: Array.from({ length: 30 }, (_, index) => testSession(`ses_${index}`, { title: "話".repeat(32_000) })),
      pending: {},
    });
    const [stored] = storage.values.values();
    expect(stored!.length).toBeLessThanOrEqual(PHONE_TAIL_CHARS / 4);
    expect((await store.load())!.catalog.length).toBeGreaterThan(0);
  });

  test("a changed saved address or daemon identity clears the replica", async () => {
    const storage = memoryTailStorage();
    const core = createCore({ autoConnect: false, includeLocal: false, persist: false, tails: { storage } });
    try {
      const { entry } = await core.registry.upsertHost({ serverId: "srv_old", url: "127.0.0.1:1" }, { localServerId: null });
      const store = createReplicaStore(storage, entry.id);
      await store.save({ catalog: [testSession("cached")], pending: {} });
      await core.registry.updateRemote(entry.id, { url: "127.0.0.1:2" });
      expect(await store.load()).toBeNull();
      await store.save({ catalog: [testSession("cached")], pending: {} });
      await core.registry.upsertHost({ serverId: "srv_new", url: "127.0.0.1:2" }, { localServerId: null, moveSavedHost: true });
      expect(await store.load()).toBeNull();
    } finally {
      core.dispose();
    }
  });

  test("a cold store seeds the catalog and pending cards from the replica before any sync", async () => {
    const storage = memoryTailStorage();
    const first = createFixtureCore({ tails: storage, offlineHost: false });
    const firstHost = first.host("local")!;
    await until(
      () => firstHost.phase() === "ready" && firstHost.sessionForms(fixtureIds.needsAnswer).length > 0,
      "the first sync and pending discovery",
    );
    const fake = fixtureTransport(first);
    first.dispose();
    await tick(50);

    const entry: HostEntry = { id: "local", kind: "local", label: "studio", url: "ws://127.0.0.1:3737/ws" };
    const link = new FakeLink(fake, { status: "offline", localServerId: fake.serverId });
    const cold = new HostStore("local", () => entry, link, {
      replica: createReplicaStore(storage, "local"),
    });
    await tick(50);
    expect(cold.phase()).toBe("disconnected");
    expect(cold.session(fixtureIds.idle)?.id).toBe(fixtureIds.idle);
    expect(cold.sessionForms(fixtureIds.needsAnswer).length).toBeGreaterThan(0);
    const confirmed = fake.permissions.filter((request) => request.sessionID === fixtureIds.longTimeline)
      .map(({ metadata: _metadata, ...request }) => request);
    expect(confirmed.length).toBeGreaterThan(0);
    expect(cold.sessionPermissions(fixtureIds.longTimeline)).toEqual(confirmed);
    // A per-session read can confirm an unchanged card before discovery answers.
    cold.setSessionInputs(fixtureIds.longTimeline, confirmed, null);

    // The live catalog replaces the cached list. A failed discovery cannot tell us whether
    // a seeded card is still pending, so an idle session keeps it until a successful read.
    fake.sessions.delete(fixtureIds.idle);
    fake.active.delete(fixtureIds.needsAnswer);
    fake.active.delete(fixtureIds.longTimeline);
    fake.forms = fake.forms.filter((form) => form.sessionID !== fixtureIds.needsAnswer);
    const fallbackForm = { id: "frm_fallback", sessionID: fixtureIds.needsPermission, title: "Fallback only", fields: [] };
    fake.forms.push(fallbackForm);
    const discovery = "POST /api/rpc/opencode-improved/sessions.pending.list";
    fake.failures.set(discovery, new Error("discovery offline"));
    link.setStatus("online");
    await until(
      () => cold.sessionForms(fixtureIds.needsPermission).some((form) => form.id === fallbackForm.id),
      "the fallback after failed discovery",
    );
    expect(cold.session(fixtureIds.idle)).toBeUndefined();
    expect(cold.sessionForms(fixtureIds.needsAnswer).map((form) => form.id)).toEqual(["frm_fx_cache"]);
    expect(cold.sessionPermissions(fixtureIds.longTimeline)).toEqual(confirmed);

    fake.failures.delete(discovery);
    await cold.sync();
    await until(() => cold.sessionForms(fixtureIds.needsAnswer).length === 0, "successful discovery to retire the unlisted card");
    cold.dispose();
  });
});

describe("kept store", () => {
  test("a value round-trips for its host and name, and clear removes only that host's", async () => {
    const storage = memoryTailStorage();
    const store = createKeptStore(storage, "h");
    const other = createKeptStore(storage, "o");
    await store.save("agents", [{ name: "Aurora" }], undefined);
    await store.save("people", { me: "alex" }, undefined);
    await other.save("agents", [], undefined);
    expect(await store.load("agents", undefined)).toEqual([{ name: "Aurora" }]);
    expect(await store.load("nothing", undefined)).toBeNull();
    await store.clear();
    expect(await store.load("agents", undefined)).toBeNull();
    expect(await store.load("people", undefined)).toBeNull();
    expect(await other.load("agents", undefined)).toEqual([]);
  });

  test("a value saved for one person is never returned to another, and is removed", async () => {
    const storage = memoryTailStorage();
    const store = createKeptStore(storage, "h");
    await store.save("agents", ["alex's private agent"], "alex");
    expect(await store.load("agents", "alex")).toEqual(["alex's private agent"]);
    // Before the host says who is here, the last person's value shows (a native app is one person's).
    expect(await store.load("agents", undefined)).toEqual(["alex's private agent"]);
    expect(await store.load("agents", "robin")).toBeNull();
    expect([...storage.values.keys()]).toEqual([]);
  });

  test("a value over the cap is not kept, and an unreadable one is removed", async () => {
    const storage = memoryTailStorage();
    const store = createKeptStore(storage, "h");
    await store.save("big", "x".repeat(KEPT_CHARS), undefined);
    expect(await store.load("big", undefined)).toBeNull();
    storage.values.set("opencode-kept:h:bad", "{not json");
    expect(await store.load("bad", undefined)).toBeNull();
    expect([...storage.values.keys()]).toEqual([]);
  });

  test("sweepKept removes the values of hosts no longer saved", async () => {
    const storage = memoryTailStorage();
    await createKeptStore(storage, "gone").save("a", 1, undefined);
    await createKeptStore(storage, "kept").save("a", 1, undefined);
    await sweepKept(storage, () => ["kept"]);
    expect(await createKeptStore(storage, "gone").load("a", undefined)).toBeNull();
    expect(await createKeptStore(storage, "kept").load("a", undefined)).toBe(1);
  });
});

describe("kept store budget", () => {
  test("past its entry count the least recently saved values go, never the one just saved", async () => {
    const storage = memoryTailStorage();
    let clock = 0;
    const store = createKeptStore(storage, "h", undefined, () => ++clock);
    for (let index = 0; index < KEPT_ENTRIES + 5; index++) await store.save(`work:${index}`, { index }, undefined);
    expect(await store.load("work:0", undefined)).toBeNull();
    expect(await store.load("work:4", undefined)).toBeNull();
    expect(await store.load("work:5", undefined)).toEqual({ index: 5 });
    expect(await store.load(`work:${KEPT_ENTRIES + 4}`, undefined)).toEqual({ index: KEPT_ENTRIES + 4 });
    // Saving an old name again makes it the newest.
    await store.save("work:5", { index: 5 }, undefined);
    await store.save("work:new", 1, undefined);
    expect(await store.load("work:5", undefined)).toEqual({ index: 5 });
    expect(await store.load("work:6", undefined)).toBeNull();
    expect([...storage.values.keys()].filter((key) => !key.endsWith(":.index")).length).toBe(KEPT_ENTRIES);
  });

  test("past its characters the least recently saved go, and a value over the budget alone is not kept", async () => {
    const storage = memoryTailStorage();
    let clock = 0;
    const store = createKeptStore(storage, "h", 1_000, () => ++clock);
    await store.save("a", "x".repeat(400), undefined);
    await store.save("b", "x".repeat(400), undefined);
    await store.save("c", "x".repeat(400), undefined);
    expect(await store.load("a", undefined)).toBeNull();
    expect(await store.load("b", undefined)).not.toBeNull();
    expect(await store.load("c", undefined)).not.toBeNull();
    await store.save("huge", "x".repeat(2_000), undefined);
    expect(await store.load("huge", undefined)).toBeNull();
    expect(await store.load("c", undefined)).not.toBeNull();
    expect(KEPT_TOTAL_CHARS).toBeLessThan(CACHE_BUDGET_CHARS);
  });
});

describe("the device's cache budget", () => {
  test("whatever the number of hosts, their pages, replicas and kept values together stay within 100 MiB", () => {
    for (const hosts of [1, 2, 3, 6, 10, 25, 100]) {
      const count = () => hosts;
      const perHost =
        hostShare(TAIL_CHARS, PAGES_SHARE, count)() + hostShare(REPLICA_CHARS, REPLICA_SHARE, count)() + hostShare(KEPT_TOTAL_CHARS, KEPT_SHARE, count)();
      expect(perHost * hosts).toBeLessThanOrEqual(CACHE_BUDGET_CHARS);
    }
    // One host alone keeps what it always did.
    expect(hostShare(TAIL_CHARS, PAGES_SHARE, () => 1)()).toBe(TAIL_CHARS);
    expect(hostShare(REPLICA_CHARS, REPLICA_SHARE, () => 1)()).toBe(REPLICA_CHARS);
    expect(hostShare(KEPT_TOTAL_CHARS, KEPT_SHARE, () => 1)()).toBe(KEPT_TOTAL_CHARS);
    // Six hosts share it: pages give way first.
    expect(hostShare(TAIL_CHARS, PAGES_SHARE, () => 6)()).toBeLessThan(TAIL_CHARS);
  });

  test("a full host (the page budget used up, the replica and kept values at their caps) fits its share of six", async () => {
    const storage = memoryTailStorage();
    const hosts = () => 6;
    let clock = 0;
    const tails = createTailStore({ storage, key: "h", chars: hostShare(TAIL_CHARS, PAGES_SHARE, hosts), now: () => ++clock });
    for (let index = 0; index < 20; index++) {
      const id = `chat${index}`;
      await tails.put([
        {
          info: testSession(id),
          messages: [{ type: "user", id: `msg_${id}`, text: "x".repeat(1_500_000), time: { created: 1 } } as unknown as CachedSession["messages"][number]],
          inbox: [],
          hasOlder: false,
        },
      ]);
    }
    const catalog = Array.from({ length: REPLICA_CATALOG }, (_, index) => ({
      ...testSession(`ses_${index}`),
      title: "t".repeat(2_000),
    }));
    await createReplicaStore(storage, "h", hostShare(REPLICA_CHARS, REPLICA_SHARE, hosts)).save({ catalog, pending: {} });
    const kept = createKeptStore(storage, "h", hostShare(KEPT_TOTAL_CHARS, KEPT_SHARE, hosts), () => ++clock);
    for (let index = 0; index < KEPT_ENTRIES + 10; index++) await kept.save(`work:${index}`, "w".repeat(100_000), undefined);
    const total = [...storage.values.values()].reduce((sum, value) => sum + value.length, 0);
    expect(total).toBeGreaterThan(0);
    expect(total).toBeLessThanOrEqual(CACHE_BUDGET_CHARS / 6);
  });
});
