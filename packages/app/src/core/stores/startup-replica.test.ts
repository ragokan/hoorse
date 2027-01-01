// Replica v3: the sidebar reads (projects, hidden projects, control folder and folder identities)
// are stored beside the catalog under a versioned key, seeded before any read answers, revalidated
// on connect, ignored when v2/other host/another version, and cleared by the existing wipes.
import { describe, expect, test } from "nsh/test";
import { effect } from "nsh";
import {
  buildFixture,
  FakeLink,
  FakeTransport,
  FIXTURE_CONTROL,
  FOLDERS,
  fixtureIds,
} from "../fixtures";
import { deferred, sleep, testProject, testSession, until } from "../fixtures/test-helpers";
import { boundReplica, createReplicaStore, REPLICA_CATALOG, type CachedReplica } from "../cache/replica-store";
import { createKeptStore } from "../cache/kept-store";
import { memoryTailStorage } from "../cache/tail-storage";
import { createTailStore } from "../cache/tail-store";
import { createCore } from "../core";
import type { HostEntry } from "../hosts/registry";
import { HostStore } from "./host-store";
import { buildSidebarFolders, buildSidebarProjects, sessionTree } from "./sidebar";

const NOW = 1_700_000_000_000;
const V3 = (id: string) => `opencode-replica:${id}:v3:data`;
const LEGACY = (id: string) => `opencode-replica:${id}:data`;

const DIRECTORIES: Record<string, string> = {
  [FOLDERS.aurora]: "prj_aurora",
  [FOLDERS.auroraWorktree]: "prj_aurora",
  [FOLDERS.harbor]: "prj_harbor",
  [FOLDERS.lab]: "prj_lab",
  [FOLDERS.notes]: "global",
};

function fixtureReplica(fake: FakeTransport, overrides: Partial<CachedReplica> = {}): CachedReplica {
  const folders = Object.fromEntries(
    Object.entries(DIRECTORIES).filter(([directory]) => [...fake.sessions.values()].some((session) => session.location.directory === directory))
      .map(([directory, projectID]) => [directory, { directory, projectID }]),
  );
  return {
    catalog: [...fake.sessions.values()],
    pending: {},
    projects: fake.data.projects,
    folders,
    hiddenProjectIDs: [],
    controlFolder: FIXTURE_CONTROL,
    ...overrides,
  };
}

function coldHost(fake: FakeTransport, storage: ReturnType<typeof memoryTailStorage>, key = "local") {
  const entry: HostEntry = key === "local"
    ? { id: "local", kind: "local", label: "studio", url: "ws://127.0.0.1:3737/ws" }
    : { id: key, kind: "remote", label: key, url: "ws://host/ws" };
  const link = new FakeLink(fake, { status: "offline", localServerId: fake.serverId });
  const host = new HostStore(key, () => entry, link, { tails: createTailStore({ storage, key }), replica: createReplicaStore(storage, key), kept: createKeptStore(storage, key) });
  return { host, link };
}

function sidebarProjects(host: HostStore) {
  const tree = sessionTree([host]);
  return buildSidebarProjects([host], tree, buildSidebarFolders([host], tree)).projects;
}

/** Each distinct value `read` takes, in order: an effect records it whenever it changes. */
function track<T>(read: () => T): T[] {
  const seen: T[] = [];
  let last: string | undefined;
  effect(() => {
    const value = read();
    const key = JSON.stringify(value) ?? "undefined";
    if (key === last) return;
    last = key;
    seen.push(value);
  });
  return seen;
}

async function waitGone(storage: ReturnType<typeof memoryTailStorage>, key: string) {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (!(await storage.getAllKeys()).includes(key)) return;
    await sleep(5);
  }
  throw new Error(`still stored: ${key}`);
}

describe("replica v3 sidebar seed", () => {
  test("rows release at 0 RTT from the seed while location.get and projects.list never answer", async () => {
    const storage = memoryTailStorage();
    const fake = new FakeTransport(buildFixture(NOW), { streamDelayMs: 1 });
    await createReplicaStore(storage, "local").save(fixtureReplica(fake));
    const { host, link } = coldHost(fake, storage);
    const gate = deferred<void>();
    const held = () => gate.promise.then(() => undefined);
    try {
      await until(() => host.sessions().length > 0, "the replica seed");
      const roots = host.sessions().filter((session) => !session.parentID && !session.time.archived);
      expect(roots.length).toBeGreaterThan(0);
      expect(host.projects().length).toBeGreaterThan(0);
      expect(host.controlFolder()).toBe(FIXTURE_CONTROL);
      for (const session of roots) expect(host.folderIdentity(session.location.directory)).not.toBeUndefined();

      fake.addRoute(async (call) => {
        if (call.method === "GET" && call.path === "/api/location") await held();
        return undefined;
      });
      fake.addRpcHandler(async (method) => {
        if (method === "projects.list" || method === "projects.hidden.list" || method === "info.get") await held();
        return undefined;
      });
      link.setStatus("online");
      await until(() => host.phase() === "ready", "the session list while side reads stay held");
      expect(host.projects().length).toBeGreaterThan(0);
      expect(host.controlFolder()).toBe(FIXTURE_CONTROL);
      expect(host.foldersLoading()).toBe(false);
      for (const session of roots) {
        expect(host.folderPending(session.location.directory)).toBe(false);
        expect(host.folderIdentity(session.location.directory)).not.toBeUndefined();
      }
      const projects = sidebarProjects(host);
      expect(projects.length).toBeGreaterThan(0);
      expect(projects.reduce((count, project) => count + project.nodes.length, 0)).toBeGreaterThan(0);
    } finally {
      gate.resolve();
      await sleep(10);
      host.dispose();
    }
  });

  test("a chat opened before the stored replica loaded shows its kept page once it has, while the host has answered nothing", async () => {
    const storage = memoryTailStorage();
    const fake = new FakeTransport(buildFixture(NOW), { streamDelayMs: 1 });
    const info = fake.sessions.get(fixtureIds.idle)!;
    const messages = fake.timelines.get(fixtureIds.idle)!.messages.slice(-20);
    await createReplicaStore(storage, "local").save(fixtureReplica(fake));
    await createTailStore({ storage, key: "local" }).put([{ info, messages, inbox: [], hasOlder: false }]);
    const gate = deferred<void>();
    // A remote host still connecting answers nothing: what shows can only come from the device.
    fake.addRoute(async () => {
      await gate.promise;
      return undefined;
    });
    const { host } = coldHost(fake, storage);
    try {
      // The app's order at a cold start: the store is made, and the screen opens its chat before the replica is read.
      expect(host.sessions().length).toBe(0);
      const timeline = host.openSession(fixtureIds.idle);
      await until(() => timeline.messages().length > 0, "the kept page, with no answer from the host");
      expect(timeline.state()).toBe("loading");
      expect(timeline.messages().map((message) => message.id)).toEqual(messages.map((message) => message.id));
      expect(timeline.syncState()?.status).not.toBe("loading");
      timeline.release();
    } finally {
      gate.resolve();
      await sleep(10);
      host.dispose();
    }
  });

  test("updatedAt: the saved time at a cold start, the moment the host went away after a sync, saved for the next launch", async () => {
    const storage = memoryTailStorage();
    const fake = new FakeTransport(buildFixture(NOW), { streamDelayMs: 1 });
    const savedAt = NOW - 3 * 3_600_000;
    await createReplicaStore(storage, "local").save(fixtureReplica(fake, { at: savedAt }));
    const { host, link } = coldHost(fake, storage);
    try {
      expect(host.updatedAt()).toBeNull();
      await until(() => host.sessions().length > 0, "the replica seed");
      expect(host.updatedAt()).toBe(savedAt);
      link.setStatus("online");
      await until(() => host.phase() === "ready", "the session list");
      const before = Date.now();
      link.setStatus("offline");
      await until(() => host.updatedAt() !== savedAt, "the stamp at disconnect");
      expect(host.updatedAt()!).toBeGreaterThanOrEqual(before);
      // The next cold start reads it from storage.
      let stored = 0;
      for (let attempt = 0; attempt < 200 && stored < before; attempt++) {
        stored = (await createReplicaStore(storage, "local").load())?.at ?? 0;
        await sleep(5);
      }
      expect(stored).toBeGreaterThanOrEqual(before);
    } finally {
      host.dispose();
    }
  });

  test("an archive and a delete are saved by the time the app hides, so neither comes back after a restart", async () => {
    const storage = memoryTailStorage();
    const fake = new FakeTransport(buildFixture(NOW), { streamDelayMs: 1 });
    const { host, link } = coldHost(fake, storage);
    try {
      link.setStatus("online");
      await until(() => host.phase() === "ready", "the session list");
      await savedReplica(storage, (replica) => replica.catalog.some((session) => session.id === fixtureIds.idle), "the first save");
      await host.archiveBranch(fixtureIds.idle, () => true);
      // Deleted by another client: only its event tells.
      await fake.call({ method: "DELETE", path: `/api/session/${fixtureIds.done}` } as never);
      await until(() => !host.session(fixtureIds.done), "the delete");
      host.setVisible(false);
      const saved = await savedReplica(storage, (replica) => !replica.catalog.some((session) => session.id === fixtureIds.done), "the delete");
      expect(saved.catalog.find((session) => session.id === fixtureIds.idle)?.time.archived).toBeDefined();
    } finally {
      host.dispose();
    }
  });

  test("usage and run events write nothing, an archive does, and a hidden app writes once, only after a change", async () => {
    const storage = memoryTailStorage();
    let writes = 0;
    const set = storage.setMany;
    storage.setMany = (entries) => {
      if (V3("local") in entries) writes++;
      return set(entries);
    };
    const fake = new FakeTransport(buildFixture(NOW), { streamDelayMs: 1 });
    const { host, link } = coldHost(fake, storage);
    const clock = Date.now;
    try {
      link.setStatus("online");
      await until(() => host.phase() === "ready", "the session list");
      await sleep(600);
      // A minute on: the spacing of saves is over, so a save scheduled now would land within its debounce.
      Date.now = () => clock() + 60_000;
      const synced = writes;
      fake.emit("session.usage.updated", { sessionID: fixtureIds.idle, cost: 1.25, tokens: { input: 10, output: 5, reasoning: 0, cache: { read: 0, write: 0 } } });
      fake.emit("session.execution.started", { sessionID: fixtureIds.idle });
      fake.emit("session.execution.succeeded", { sessionID: fixtureIds.idle });
      await sleep(600);
      expect(host.sessionCost(fixtureIds.idle)).toBe(1.25);
      expect(writes).toBe(synced);
      host.setVisible(false);
      await until(() => writes === synced + 1, "the hidden app's write");
      host.setVisible(true);
      host.setVisible(false);
      await sleep(100);
      expect(writes).toBe(synced + 1);
      const relaunched = coldHost(fake, storage).host;
      await until(() => relaunched.sessionCost(fixtureIds.idle) === 1.25, "the saved cost at the next launch");
      relaunched.dispose();
      host.setVisible(true);
      Date.now = () => clock() + 120_000;
      await host.archiveBranch(fixtureIds.idle, () => true);
      await until(() => writes > synced + 1, "the archive's write");
    } finally {
      Date.now = clock;
      host.dispose();
    }
  });

  test("a replica saved for another person is never shown, and is removed; the same person's is", async () => {
    const storage = memoryTailStorage();
    const fake = new FakeTransport(buildFixture(NOW), { streamDelayMs: 1 });
    await createReplicaStore(storage, "local").save(fixtureReplica(fake, { person: "alex" }));
    // Before the load: robin is known first (the web shell reads who is signed in before its first frame).
    const first = coldHost(fake, storage);
    first.host.setPerson("robin");
    try {
      await waitGone(storage, V3("local"));
      expect(first.host.sessions().length).toBe(0);
    } finally {
      first.host.dispose();
    }
    // The same person: kept, and the next save is theirs.
    await createReplicaStore(storage, "local").save(fixtureReplica(fake, { person: "alex" }));
    const second = coldHost(fake, storage);
    second.host.setPerson("alex");
    try {
      await until(() => second.host.sessions().length > 0, "the replica seed");
      second.link.setStatus("online");
      await until(() => second.host.phase() === "ready", "the session list");
      expect((await savedReplica(storage, (replica) => replica.person === "alex", "alex's stamp")).person).toBe("alex");
    } finally {
      second.host.dispose();
    }
  });

  test("a person found after the replica showed takes the other person's cache off the screen and off the disk", async () => {
    const storage = memoryTailStorage();
    const fake = new FakeTransport(buildFixture(NOW), { streamDelayMs: 1 });
    await createReplicaStore(storage, "local").save(fixtureReplica(fake, { person: "alex" }));
    await createKeptStore(storage, "local").save("trustme-agents", ["Harbor"], "alex");
    const { host } = coldHost(fake, storage);
    let dropped = 0;
    host.onCacheDropped(() => dropped++);
    try {
      await until(() => host.sessions().length > 0, "the replica seed");
      expect(await host.kept("trustme-agents")).toEqual(["Harbor"]);
      host.setPerson("robin");
      await until(() => host.sessions().length === 0, "alex's rows gone");
      expect(dropped).toBe(1);
      await waitGone(storage, V3("local"));
      await waitGone(storage, "opencode-kept:local:trustme-agents");
      expect(await host.kept("trustme-agents")).toBeNull();
    } finally {
      host.dispose();
    }
  });

  test("a person found after a sync keeps the rows the host itself listed, the ones it found as they were saved too", async () => {
    const storage = memoryTailStorage();
    const fake = new FakeTransport(buildFixture(NOW), { streamDelayMs: 1 });
    await createReplicaStore(storage, "local").save(fixtureReplica(fake, { person: "alex" }));
    const { host, link } = coldHost(fake, storage);
    // The cards not read yet: until then the host still holds what it was seeded with.
    const gate = deferred<void>();
    fake.addRpcHandler(async (method) => (method === "sessions.pending.list" ? gate.promise.then(() => undefined) : undefined));
    try {
      await until(() => host.sessions().length > 0, "the replica seed");
      const rows = host.sessions().length;
      link.setStatus("online");
      await until(() => host.phase() === "ready", "the sync");
      host.setPerson("robin");
      expect(host.sessions()).toHaveLength(rows);
    } finally {
      gate.resolve();
      host.dispose();
    }
  });
  test("removing a host or changing its connection clears what it kept too", async () => {
    const storage = memoryTailStorage();
    const core = createCore({ autoConnect: false, includeLocal: false, persist: false, tails: { storage } });
    try {
      const first = await core.registry.upsertHost({ serverId: "srv_one", url: "127.0.0.1:1" }, { localServerId: null });
      core.host(first.entry.id)!.keep("trustme-agents", ["Aurora"]);
      await until(() => storage.values.has(`opencode-kept:${first.entry.id}:trustme-agents`), "the kept value");
      await core.registry.removeHost(first.entry.id);
      await waitGone(storage, `opencode-kept:${first.entry.id}:trustme-agents`);

      const second = await core.registry.upsertHost({ serverId: "srv_pw", url: "127.0.0.1:2" }, { localServerId: null });
      core.host(second.entry.id)!.keep("automations", []);
      await until(() => storage.values.has(`opencode-kept:${second.entry.id}:automations`), "the kept value");
      await core.registry.updateRemote(second.entry.id, { password: "changed" });
      await waitGone(storage, `opencode-kept:${second.entry.id}:automations`);
    } finally {
      core.dispose();
    }
  });

  test("a v2 replica is left untouched and ignored", async () => {
    const storage = memoryTailStorage();
    const fake = new FakeTransport(buildFixture(NOW), { streamDelayMs: 1 });
    const legacy = JSON.stringify({ v: 2, catalog: [testSession("ses_v2")], pending: {} });
    await storage.setMany({ [LEGACY("local")]: legacy });
    expect(await createReplicaStore(storage, "local").load()).toBeNull();
    const { host } = coldHost(fake, storage);
    try {
      await sleep(20);
      expect(host.sessions().length).toBe(0);
      expect(host.projects().length).toBe(0);
      expect(await storage.getItem(LEGACY("local"))).toBe(legacy);
    } finally {
      host.dispose();
    }
  });

  test("a saved replica this build cannot read is removed, and the host is read as on a first start", async () => {
    const storage = memoryTailStorage();
    const fake = new FakeTransport(buildFixture(NOW), { streamDelayMs: 1 });
    const saved = JSON.parse(boundReplica(fixtureReplica(fake)));
    const broken = [
      { ...saved, catalog: [null] },
      { ...saved, pending: undefined },
      // Only what shows the sessions trips over this one.
      { ...saved, catalog: [{ id: "ses_old_shape" }, { id: "ses_older_shape" }] },
    ];
    for (const raw of ["{not json", ...broken.map((replica) => JSON.stringify(replica))]) {
      await storage.setMany({ [V3("local")]: raw });
      const { host, link } = coldHost(fake, storage);
      const shown = track(() => host.sessions().map((session) => session.id));
      try {
        await waitGone(storage, V3("local"));
        await sleep(20);
        expect(shown).toEqual([[]]);
        expect({ projects: host.projects(), control: host.controlFolder(), hidden: host.hiddenProjectIDs(), at: host.updatedAt() })
          .toEqual({ projects: [], control: null, hidden: [], at: null });
        link.setStatus("online");
        await until(() => host.phase() === "ready" && host.projects().length > 0 && !host.foldersLoading(), "the fresh sync");
        expect(host.session(fixtureIds.idle)?.id).toBe(fixtureIds.idle);
      } finally {
        host.dispose();
      }
      await storage.removeMany([V3("local")]);
    }
  });

  test("a host comes online whatever shape its saved projects and sessions have", async () => {
    const storage = memoryTailStorage();
    const fake = new FakeTransport(buildFixture(NOW), { streamDelayMs: 1 });
    const saved = JSON.parse(boundReplica(fixtureReplica(fake)));
    const old = { id: "prj_old", canonical: "/old", name: "Old" };
    for (const { replica, kept } of [
      { replica: { ...saved, projects: [old] }, kept: true },
      { replica: { ...saved, projects: { old } }, kept: false },
      { replica: { ...saved, catalog: [{ ...saved.catalog[0], id: "ses_nowhere", location: undefined }] }, kept: false },
    ]) {
      await storage.setMany({ [V3("local")]: JSON.stringify(replica) });
      const { host, link } = coldHost(fake, storage);
      try {
        await sleep(50);
        expect(host.sessions().length > 0).toBe(kept);
        expect((await storage.getAllKeys()).includes(V3("local"))).toBe(kept);
        link.setStatus("online");
        await until(() => host.phase() === "ready" && host.session(fixtureIds.idle) !== undefined, "the fresh sync");
      } finally {
        host.dispose();
      }
      await storage.removeMany([V3("local")]);
    }
  });
  test("a seeded folder identity replaced by a differing fresh answer moves rows once, never empty", async () => {
    const storage = memoryTailStorage();
    const fake = new FakeTransport(buildFixture(NOW), { streamDelayMs: 1 });
    const replica = fixtureReplica(fake);
    await createReplicaStore(storage, "local").save({
      ...replica,
      folders: { ...replica.folders, [FOLDERS.notes]: null },
    });
    const { host, link } = coldHost(fake, storage);
    const locationGate = deferred<void>();
    fake.addRoute(async (call) => {
      if (call.method === "GET" && call.path === "/api/location") await locationGate.promise;
      return undefined;
    });
    try {
      await until(() => host.sessions().length > 0 && host.projects().length > 0, "the replica seed");
      expect(host.folderIdentity(FOLDERS.notes)).toBe(null);
      link.setStatus("online");
      await until(() => host.phase() === "ready", "the session list while location.get is held");
      expect(host.folderIdentity(FOLDERS.notes)).toBe(null);
      const identities = track(() => host.folderIdentity(FOLDERS.notes));
      const rowSnapshots = track(() => sidebarProjects(host).flatMap((project) => project.nodes.map((node) => node.session.id)).sort());
      expect(identities).toEqual([null]);
      expect(rowSnapshots.length).toBe(1);
      expect(rowSnapshots[0]!.length).toBeGreaterThan(0);
      expect(rowSnapshots[0]).not.toContain(fixtureIds.notes);

      locationGate.resolve();
      await until(() => host.folderIdentity(FOLDERS.notes) !== null && host.folderIdentity(FOLDERS.notes) !== undefined, "the fresh identity", 1000);
      await until(() => !host.foldersLoading() && host.projects().length > 0, "the fresh side reads", 1000);
      await sleep(20);
      expect(identities).toEqual([null, { directory: FOLDERS.notes, projectID: "global" }]);
      expect(rowSnapshots.length).toBeLessThanOrEqual(2);
      for (const rows of rowSnapshots) expect(rows.length).toBeGreaterThan(0);
      expect(rowSnapshots.at(-1)).toContain(fixtureIds.notes);
    } finally {
      locationGate.resolve();
      host.dispose();
    }
  });

  test("seeded projects, hidden projects and control folder are replaced once without an empty state", async () => {
    const storage = memoryTailStorage();
    const fake = new FakeTransport(buildFixture(NOW), { streamDelayMs: 1 });
    const seededProjects = fake.data.projects.filter((project) => project.id !== "prj_lab");
    await createReplicaStore(storage, "local").save(fixtureReplica(fake, {
      projects: seededProjects,
      hiddenProjectIDs: ["prj_seed_hidden"],
      controlFolder: "/seed/control",
    }));
    const { host, link } = coldHost(fake, storage);
    try {
      await until(() => host.sessions().length > 0 && host.projects().length > 0, "the replica seed");
      expect(host.projects().map((project) => project.id)).not.toContain("prj_lab");
      expect(host.hiddenProjectIDs()).toEqual(["prj_seed_hidden"]);
      expect(host.controlFolder()).toBe("/seed/control");
      const projectCounts = track(() => host.projects().length);
      const hiddenSnapshots = track(() => [...host.hiddenProjectIDs()]);
      const controls = track(() => host.controlFolder());
      expect(projectCounts).toEqual([seededProjects.length]);
      expect(hiddenSnapshots).toEqual([["prj_seed_hidden"]]);
      expect(controls).toEqual(["/seed/control"]);

      link.setStatus("online");
      await until(() => host.projects().some((project) => project.id === "prj_lab"), "the fresh projects", 1000);
      await until(() => host.hiddenProjectIDs().length === 0, "the fresh hidden list", 1000);
      await until(() => host.controlFolder() === FIXTURE_CONTROL, "the fresh control folder", 1000);
      await sleep(20);
      expect(projectCounts.length).toBeLessThanOrEqual(2);
      for (const count of projectCounts) expect(count).toBeGreaterThan(0);
      expect(projectCounts.at(-1)).toBeGreaterThanOrEqual(seededProjects.length + 1);
      expect(hiddenSnapshots.length).toBeLessThanOrEqual(2);
      expect(hiddenSnapshots.at(-1)).toEqual([]);
      expect(controls.length).toBeLessThanOrEqual(2);
      expect(controls.at(-1)).toBe(FIXTURE_CONTROL);
    } finally {
      host.dispose();
    }
  });
});

describe("replica v3 bounds, round-trip and wipes", () => {
  test("boundReplica keeps v3 sidebar reads, caps the catalog at 500 and fits the character budget", () => {
    const catalog = Array.from({ length: REPLICA_CATALOG + 25 }, (_, index) =>
      testSession(`ses_${index}`, { location: { directory: "/work" } }));
    const projects = Array.from({ length: 26 }, (_, index) => testProject(`prj_${index}`, `/work/p${index}`, `P${index}`));
    const folders = Object.fromEntries(projects.map((project) => [project.canonical, { directory: project.canonical, projectID: project.id }]));
    const replica: CachedReplica = {
      catalog,
      pending: { ses_0: { permissions: [], forms: [] }, ses_gone: { permissions: [], forms: [] } },
      projects,
      folders,
      hiddenProjectIDs: ["prj_hidden"],
      controlFolder: "/control",
    };
    const parsed = JSON.parse(boundReplica(replica)) as Record<string, any>;
    expect(parsed.v).toBe(3);
    expect(parsed.catalog.length).toBe(REPLICA_CATALOG);
    expect(parsed.projects).toHaveLength(26);
    expect(Object.keys(parsed.folders)).toHaveLength(26);
    expect(parsed.hiddenProjectIDs).toEqual(["prj_hidden"]);
    expect(parsed.controlFolder).toBe("/control");
    expect(Object.keys(parsed.pending)).toEqual(["ses_0"]);

    const large = Array.from({ length: 30 }, (_, index) => testSession(`ses_${index}`, { title: "x".repeat(4000) }));
    const text = boundReplica({ ...replica, catalog: large }, 80_000);
    expect(text.length).toBeLessThanOrEqual(80_000);
    const tight = JSON.parse(text) as Record<string, any>;
    expect(tight.projects).toHaveLength(26);
    expect(Object.keys(tight.folders)).toHaveLength(26);
    expect(tight.catalog.length).toBeGreaterThan(0);
    expect(tight.catalog.length).toBeLessThan(30);

    const hugeProjects = Array.from({ length: 100 }, (_, index) => testProject(`prj_${index}`, `/work/p${index}`, "n".repeat(400)));
    const tiny = boundReplica({ ...replica, catalog: [testSession("ses_1")], projects: hugeProjects }, 8_000);
    expect(tiny.length).toBeLessThanOrEqual(8_000);
    const trimmed = JSON.parse(tiny) as Record<string, any>;
    expect(Array.isArray(trimmed.projects) ? trimmed.projects.length : 0).toBeLessThan(100);
  });

  test("removing a host or changing its address, password or serverId clears the v3 replica", async () => {
    const storage = memoryTailStorage();
    const core = createCore({ autoConnect: false, includeLocal: false, persist: false, tails: { storage } });
    try {
      const replica: CachedReplica = {
        catalog: [testSession("ses_1")],
        pending: {},
        projects: [],
        folders: {},
        hiddenProjectIDs: [],
        controlFolder: null,
      };
      const first = await core.registry.upsertHost({ serverId: "srv_one", url: "127.0.0.1:1" }, { localServerId: null });
      await createReplicaStore(storage, first.entry.id).save(replica);
      expect((await storage.getAllKeys()).includes(V3(first.entry.id))).toBe(true);
      await core.registry.removeHost(first.entry.id);
      await waitGone(storage, V3(first.entry.id));

      const second = await core.registry.upsertHost({ serverId: "srv_pw", url: "127.0.0.1:2" }, { localServerId: null });
      await createReplicaStore(storage, second.entry.id).save(replica);
      await core.registry.updateRemote(second.entry.id, { password: "changed" });
      await waitGone(storage, V3(second.entry.id));

      const moved = await core.registry.upsertHost({ serverId: "srv_moved", url: "127.0.0.1:4" }, { localServerId: null });
      await createReplicaStore(storage, moved.entry.id).save(replica);
      await core.registry.updateRemote(moved.entry.id, { url: "127.0.0.1:5" });
      await waitGone(storage, V3(moved.entry.id));

      const third = await core.registry.upsertHost({ serverId: "srv_old", url: "127.0.0.1:3" }, { localServerId: null });
      await createReplicaStore(storage, third.entry.id).save(replica);
      await core.registry.upsertHost({ serverId: "srv_new", url: "127.0.0.1:3" }, { localServerId: null, moveSavedHost: true });
      await waitGone(storage, V3(third.entry.id));
    } finally {
      core.dispose();
    }
  });
});

async function savedReplica(storage: ReturnType<typeof memoryTailStorage>, predicate: (replica: CachedReplica) => boolean, label: string) {
  const store = createReplicaStore(storage, "local");
  for (let attempt = 0; attempt < 400; attempt++) {
    const replica = await store.load();
    if (replica && predicate(replica)) return replica;
    await sleep(10);
  }
  throw new Error(`no saved replica: ${label}`);
}

describe("replica v3 saves only what answered", () => {
  test("a side read still in flight when the replica is saved leaves its field out, then the answer is saved", async () => {
    const storage = memoryTailStorage();
    const fake = new FakeTransport(buildFixture(NOW), { streamDelayMs: 1 });
    const { host, link } = coldHost(fake, storage);
    const gate = deferred<void>();
    fake.addRoute(async (call) => {
      if (call.method === "GET" && call.path === "/api/project") await gate.promise;
      return undefined;
    });
    fake.addRpcHandler(async (method) => {
      if (method === "projects.list" || method === "projects.hidden.list" || method === "info.get") await gate.promise;
      return undefined;
    });
    try {
      link.setStatus("online");
      await until(() => host.phase() === "ready", "the session list while the side reads are held");
      const early = await savedReplica(storage, (replica) => replica.catalog.length > 0, "the catalog");
      expect(early.projects).toBeUndefined();
      expect(early.hiddenProjectIDs).toBeUndefined();
      expect(early.controlFolder).toBeUndefined();
      gate.resolve();
      const late = await savedReplica(
        storage,
        (replica) => (replica.projects?.length ?? 0) > 0 && replica.hiddenProjectIDs !== undefined && replica.controlFolder === FIXTURE_CONTROL,
        "the answers",
      );
      expect(late.projects!.length).toBeGreaterThan(0);
    } finally {
      gate.resolve();
      await sleep(10);
      host.dispose();
    }
  });

  test("side reads that fail are not saved as empty answers", async () => {
    const storage = memoryTailStorage();
    const fake = new FakeTransport(buildFixture(NOW), { streamDelayMs: 1 });
    const failure = new Error("offline");
    fake.failures.set("GET /api/project", failure);
    fake.addRpcHandler(async (method) => {
      if (method === "projects.list" || method === "projects.hidden.list" || method === "info.get") throw failure;
      return undefined;
    });
    const { host, link } = coldHost(fake, storage);
    try {
      link.setStatus("online");
      await until(() => host.phase() === "ready", "the session list");
      await sleep(600);
      const saved = await savedReplica(storage, (replica) => replica.catalog.length > 0, "the catalog");
      expect(saved.projects).toBeUndefined();
      expect(saved.hiddenProjectIDs).toBeUndefined();
      expect(saved.controlFolder).toBeUndefined();
    } finally {
      host.dispose();
    }
  });

  test("a folder nothing names any more is dropped from the saved replica", async () => {
    const storage = memoryTailStorage();
    const fake = new FakeTransport(buildFixture(NOW), { streamDelayMs: 1 });
    const gone = "/removed/old-worktree";
    const seed = fixtureReplica(fake);
    await createReplicaStore(storage, "local").save({ ...seed, folders: { ...seed.folders, [gone]: { directory: gone, projectID: "global" } } });
    const { host, link } = coldHost(fake, storage);
    try {
      await until(() => host.sessions().length > 0, "the replica seed");
      link.setStatus("online");
      await until(() => host.phase() === "ready" && !host.foldersLoading(), "the fresh sync");
      const saved = await savedReplica(
        storage,
        (replica) => replica.folders !== undefined && Object.keys(replica.folders).length > 0 && !(gone in replica.folders),
        "the pruned folders",
      );
      expect(Object.keys(saved.folders!).length).toBeGreaterThan(0);
    } finally {
      host.dispose();
    }
  });
});
