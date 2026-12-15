// The saved last-session selection: what it stores (a session with its captured parent, or a
// new-session draft), the key it is stored under, hydration, and the reconcile that moves or clears
// it when the remembered session is archived or deleted. In nsh the stored serverId is the Core
// host id (routes name hosts by it).
//   nsh test -j 1 src/app/navigation/last-session-selection.test.ts
import { expect, test } from "nsh/test";
import { STORAGE_KEYS } from "../storage";
import {
  createLastSessionSelectionStore,
  LAST_SESSION_SELECTION_STORAGE_KEY,
  lastSessionSelectionStore,
  loadLastSessionSelection,
  reconcileLastSessionSelection,
  selectionForRoute,
  type LastSessionCatalogEntry,
  type LastSessionSelectionStorage,
} from "./last-session-selection";
import type { Route } from "./routes";

function memory(initial: string | null) {
  let value = initial;
  const writes: string[] = [];
  return {
    storage: {
      read: async () => value,
      write: async (next: string) => {
        value = next;
        writes.push(next);
      },
      clear: async () => {
        value = null;
      },
    },
    writes,
    value: () => value,
  };
}

async function hydrated(stored: unknown) {
  let raw: string | null = null;
  if (typeof stored === "string") raw = stored;
  else if (stored !== null) raw = JSON.stringify(stored);
  const backing = memory(raw);
  const store = createLastSessionSelectionStore(backing.storage);
  await store.hydrate();
  return { store, backing };
}

const entry = (id: string, extra: Partial<LastSessionCatalogEntry> = {}): LastSessionCatalogEntry => ({
  id,
  time: {},
  ...extra,
});

test("is stored under the key earlier builds used", () => {
  expect(LAST_SESSION_SELECTION_STORAGE_KEY).toBe("hoorse:last-session-selection");
  expect(STORAGE_KEYS.lastSessionSelection).toBe(LAST_SESSION_SELECTION_STORAGE_KEY);
});

test("reads the shapes the source wrote, trimming ids and dropping unknown keys", async () => {
  const cases: [unknown, unknown][] = [
    [{ serverId: "srv_a", sessionID: "ses_1" }, { serverId: "srv_a", sessionID: "ses_1" }],
    [
      { serverId: "srv_a", sessionID: "ses_2", parentSession: { serverId: "srv_a", sessionID: "ses_1" } },
      { serverId: "srv_a", sessionID: "ses_2", parentSession: { serverId: "srv_a", sessionID: "ses_1" } },
    ],
    [
      { serverId: "srv_a", sessionID: "ses_2", parentSession: null },
      { serverId: "srv_a", sessionID: "ses_2", parentSession: null },
    ],
    [
      { serverId: "srv_a", newSession: { folder: "/work/app", draftId: "d1", draftServerId: "srv_b" } },
      { serverId: "srv_a", newSession: { folder: "/work/app", draftId: "d1", draftServerId: "srv_b" } },
    ],
    [
      { serverId: "srv_a", newSession: { folder: "/work/app" } },
      { serverId: "srv_a", newSession: { folder: "/work/app" } },
    ],
    [{ serverId: " srv_a ", sessionID: " ses_1 " }, { serverId: "srv_a", sessionID: "ses_1" }],
    [
      { serverId: "srv_a", sessionID: "ses_1", folder: "/x", n: 1 },
      { serverId: "srv_a", sessionID: "ses_1" },
    ],
    [
      { serverId: "srv_a", sessionID: "ses_1", newSession: { folder: "/work" } },
      { serverId: "srv_a", sessionID: "ses_1" },
    ],
    [
      { serverId: "srv_a", newSession: { folder: "/work", title: "old", draftId: "d" }, other: true },
      { serverId: "srv_a", newSession: { folder: "/work", draftId: "d" } },
    ],
  ];
  for (const [stored, expected] of cases) {
    const { store } = await hydrated(stored);
    expect(store.getSelection()).toEqual(expected);
  }
});

test("discards a malformed selection and clears the key", async () => {
  const bad: unknown[] = [
    { serverId: "", sessionID: "ses_1" },
    { serverId: "srv_a", sessionID: "   " },
    { serverId: "srv_a" },
    { serverId: "srv_a", sessionID: 1 },
    { serverId: "srv_a", newSession: {} },
    { serverId: "srv_a", newSession: { folder: 3 } },
    { serverId: "srv_a", sessionID: "s", parentSession: {} },
    { serverId: "srv_a", sessionID: "s", parentSession: "p" },
    [],
    "x",
    "{",
  ];
  for (const stored of bad) {
    const { store, backing } = await hydrated(stored);
    expect(store.getSelection()).toBe(null);
    expect(backing.value()).toBe(null);
  }
  const nullText = await hydrated("null");
  expect(nullText.store.getSelection()).toBe(null);
  expect(nullText.backing.value()).toBe(null);
});

test("remembers a selection with trimmed ids and writes it; an empty id is ignored", async () => {
  const { store, backing } = await hydrated(null);
  store.remember({ serverId: " srv_a ", sessionID: " ses_1 " });
  expect(store.getSelection()).toEqual({ serverId: "srv_a", sessionID: "ses_1" });
  await Promise.resolve();
  expect(JSON.parse(backing.writes.at(-1) ?? "null")).toEqual({ serverId: "srv_a", sessionID: "ses_1" });
  store.remember({ serverId: "srv_a", sessionID: "  " });
  expect(store.getSelection()).toEqual({ serverId: "srv_a", sessionID: "ses_1" });
  store.remember({ serverId: "srv_a", newSession: { folder: "/work", draftId: "d" } });
  expect(store.getSelection()).toEqual({ serverId: "srv_a", newSession: { folder: "/work", draftId: "d" } });
  store.remember(null);
  expect(store.getSelection()).toBe(null);
  await Promise.resolve();
  expect(backing.value()).toBe(null);
});

test("remembering the same session again keeps its captured parent", async () => {
  const { store } = await hydrated(null);
  store.remember({ serverId: "srv_a", sessionID: "ses_child" });
  store.captureParent("srv_a", [entry("ses_child", { parentID: "ses_parent" }), entry("ses_parent")]);
  expect(store.getSelection()).toEqual({
    serverId: "srv_a",
    sessionID: "ses_child",
    parentSession: { serverId: "srv_a", sessionID: "ses_parent" },
  });
  store.remember({ serverId: "srv_a", sessionID: "ses_child" });
  expect(store.getSelection()).toEqual({
    serverId: "srv_a",
    sessionID: "ses_child",
    parentSession: { serverId: "srv_a", sessionID: "ses_parent" },
  });
});

test("reconcile refreshes the parent of a live session and clears a cleared parent", async () => {
  const { store } = await hydrated({ serverId: "srv_a", sessionID: "ses_1" });
  store.reconcileSessions([entry("ses_1", { parentID: "ses_0" })], true);
  expect(store.getSelection()).toEqual({
    serverId: "srv_a",
    sessionID: "ses_1",
    parentSession: { serverId: "srv_a", sessionID: "ses_0" },
  });
  store.reconcileSessions([entry("ses_1")], true);
  expect(store.getSelection()).toEqual({ serverId: "srv_a", sessionID: "ses_1", parentSession: null });
});

test("reconcile moves an archived or deleted session to its live parent, else clears", async () => {
  const archivedChild = await hydrated({
    serverId: "srv_a",
    sessionID: "ses_child",
    parentSession: { serverId: "srv_a", sessionID: "ses_parent" },
  });
  archivedChild.store.reconcileSessions(
    [entry("ses_child", { parentID: "ses_parent", time: { archived: 1 } }), entry("ses_parent")],
    true,
  );
  expect(archivedChild.store.getSelection()).toEqual({ serverId: "srv_a", sessionID: "ses_parent" });

  const deletedChild = await hydrated({
    serverId: "srv_a",
    sessionID: "ses_child",
    parentSession: { serverId: "srv_a", sessionID: "ses_parent" },
  });
  deletedChild.store.reconcileSessions([entry("ses_parent")], true);
  expect(deletedChild.store.getSelection()).toEqual({ serverId: "srv_a", sessionID: "ses_parent" });

  const archivedRoot = await hydrated({ serverId: "srv_a", sessionID: "ses_1" });
  archivedRoot.store.reconcileSessions([entry("ses_1", { time: { archived: 1 } })], true);
  expect(archivedRoot.store.getSelection()).toBe(null);

  const archivedParent = await hydrated({
    serverId: "srv_a",
    sessionID: "ses_child",
    parentSession: { serverId: "srv_a", sessionID: "ses_parent" },
  });
  archivedParent.store.reconcileSessions(
    [entry("ses_child", { time: { archived: 1 } }), entry("ses_parent", { time: { archived: 1 } })],
    true,
  );
  expect(archivedParent.store.getSelection()).toBe(null);
});

test("reconcile keeps a missing session while the catalog is not ready, and never touches a new session", async () => {
  const { store } = await hydrated({ serverId: "srv_a", sessionID: "ses_gone" });
  store.reconcileSessions([], false);
  expect(store.getSelection()).toEqual({ serverId: "srv_a", sessionID: "ses_gone" });
  store.reconcileSessions([], true);
  expect(store.getSelection()).toBe(null);

  const draft = await hydrated({ serverId: "srv_a", newSession: { folder: "/repo", draftId: "d1" } });
  draft.store.reconcileSessions([], true);
  expect(draft.store.getSelection()).toEqual({ serverId: "srv_a", newSession: { folder: "/repo", draftId: "d1" } });
});

test("a selection remembered while hydration is pending wins over the stored one", async () => {
  let resolveRead: (value: string | null) => void = () => {};
  const read = new Promise<string | null>((resolve) => {
    resolveRead = resolve;
  });
  const writes: string[] = [];
  const store = createLastSessionSelectionStore({
    read: () => read,
    write: async (next) => {
      writes.push(next);
    },
    clear: async () => {},
  });
  const hydration = store.hydrate();
  store.remember({ serverId: "host/a", sessionID: "deep-link" });
  resolveRead(JSON.stringify({ serverId: "other", sessionID: "stale" }));
  await hydration;
  expect(store.isHydrated()).toBe(true);
  expect(store.getSelection()).toEqual({ serverId: "host/a", sessionID: "deep-link" });
  expect(writes).toEqual([JSON.stringify({ serverId: "host/a", sessionID: "deep-link" })]);
});

test("only live session and new-session routes remember a selection", () => {
  const session: Route = { kind: "session", hostId: "remote", sessionId: "ses_1" };
  expect(selectionForRoute(session)).toEqual({ serverId: "remote", sessionID: "ses_1" });
  expect(selectionForRoute({ ...session, archived: true })).toBe(null);
  expect(selectionForRoute({ kind: "new", hostId: "remote" })).toEqual({
    serverId: "remote",
    newSession: { folder: "" },
  });
  expect(
    selectionForRoute({ kind: "new", hostId: "remote", folder: "/work", draftId: "d1", draftHostId: "other" }),
  ).toEqual({ serverId: "remote", newSession: { folder: "/work", draftId: "d1", draftServerId: "other" } });
  const others: Route[] = [
    { kind: "history" },
    { kind: "machine" },
    { kind: "folder", hostId: "remote", folder: "/work" },
    { kind: "settings", page: "hosts" },
    { kind: "startup" },
  ];
  for (const route of others) expect(selectionForRoute(route)).toBe(null);
});

test("an empty draft id is kept, as the source keeps it", () => {
  expect(selectionForRoute({ kind: "new", hostId: "remote", folder: "/work", draftId: "", draftHostId: "" })).toEqual({
    serverId: "remote",
    newSession: { folder: "/work", draftId: "", draftServerId: "" },
  });
  expect(selectionForRoute({ kind: "new", hostId: "remote", draftId: "" })).toEqual({
    serverId: "remote",
    newSession: { folder: "", draftId: "" },
  });
});

test("reconcile clears a gone host for either shape once loaded, and keeps it before", async () => {
  await loadLastSessionSelection();
  const gone = [{ id: "elsewhere" }];
  // A session selection: kept while the registry has not loaded, cleared once it has.
  lastSessionSelectionStore.remember({ serverId: "remote", sessionID: "ses_1" });
  reconcileLastSessionSelection({ hosts: gone, registryLoaded: false, catalog: [entry("ses_1")], ready: true });
  expect(lastSessionSelectionStore.getSelection()).toEqual({ serverId: "remote", sessionID: "ses_1" });
  reconcileLastSessionSelection({ hosts: gone, registryLoaded: true, catalog: [entry("ses_1")], ready: true });
  expect(lastSessionSelectionStore.getSelection()).toBe(null);
  // A new-session selection: the host check comes first for this shape too, even though its
  // catalog is never reconciled.
  lastSessionSelectionStore.remember({ serverId: "remote", newSession: { folder: "/work", draftId: "d1" } });
  reconcileLastSessionSelection({ hosts: gone, registryLoaded: false, catalog: [], ready: true });
  expect(lastSessionSelectionStore.getSelection()).toEqual({
    serverId: "remote",
    newSession: { folder: "/work", draftId: "d1" },
  });
  reconcileLastSessionSelection({ hosts: gone, registryLoaded: true, catalog: [], ready: true });
  expect(lastSessionSelectionStore.getSelection()).toBe(null);
  // And a new-session selection on a present host is left alone.
  lastSessionSelectionStore.remember({ serverId: "remote", newSession: { folder: "/work" } });
  reconcileLastSessionSelection({ hosts: [{ id: "remote" }], registryLoaded: true, catalog: [], ready: true });
  expect(lastSessionSelectionStore.getSelection()).toEqual({ serverId: "remote", newSession: { folder: "/work" } });
  lastSessionSelectionStore.remember(null);
});

test("a rejected storage clear keeps the in-memory selection", async () => {
  const store = createLastSessionSelectionStore({
    read: async () => JSON.stringify({ serverId: "srv_a", sessionID: "ses_1" }),
    write: async () => {},
    clear: async () => {
      throw new Error("clear failed");
    },
  });
  await store.hydrate();
  expect(store.getSelection()).toEqual({ serverId: "srv_a", sessionID: "ses_1" });
  store.remember(null);
  await Promise.resolve();
  await Promise.resolve();
  expect(store.getSelection()).toBe(null);
});

test("a malformed stored selection whose clear rejects stays cleared in memory", async () => {
  const store = createLastSessionSelectionStore({
    read: async () => "{",
    write: async () => {},
    clear: async () => {
      throw new Error("clear failed");
    },
  });
  await store.hydrate();
  await Promise.resolve();
  expect(store.getSelection()).toBe(null);
  expect(store.isHydrated()).toBe(true);
});

test("a rejected storage read hydrates empty and later remembers stay in memory", async () => {
  const store = createLastSessionSelectionStore({
    read: async () => {
      throw new Error("read failed");
    },
    write: async () => {
      throw new Error("write failed");
    },
    clear: async () => {
      throw new Error("clear failed");
    },
  });
  await store.hydrate();
  expect(store.getSelection()).toBe(null);
  expect(store.isHydrated()).toBe(true);
  store.remember({ serverId: "srv_a", sessionID: "ses_1" });
  await Promise.resolve();
  expect(store.getSelection()).toEqual({ serverId: "srv_a", sessionID: "ses_1" });
});

test("a read that rejects while hydration is pending does not overwrite a remembered selection", async () => {
  let rejectRead: (error: unknown) => void = () => {};
  const read = new Promise<string | null>((_resolve, reject) => {
    rejectRead = reject;
  });
  const storage: LastSessionSelectionStorage = {
    read: () => read,
    write: async () => {
      throw new Error("write failed");
    },
    clear: async () => {
      throw new Error("clear failed");
    },
  };
  const store = createLastSessionSelectionStore(storage);
  const hydration = store.hydrate();
  store.remember({ serverId: "host/a", sessionID: "deep-link" });
  rejectRead(new Error("read failed"));
  await hydration;
  await Promise.resolve();
  expect(store.isHydrated()).toBe(true);
  expect(store.getSelection()).toEqual({ serverId: "host/a", sessionID: "deep-link" });
});
