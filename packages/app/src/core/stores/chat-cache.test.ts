// The chat cache: a chat opened before shows the newest page this device kept while the host reads
// it, also after a restart, only while the chat is unchanged on the host; saves are spaced while a
// reply streams and run at once when the app goes to the background; a deleted chat, a removed host
// and a changed password lose their pages.
import { readyFixtureCore, sleep, until } from "../fixtures/test-helpers";
import { expect, test } from "nsh/test";
import { createCore } from "../core";
import { createFixtureCore, fixtureIds, fixtureTransport } from "../fixtures";
import process from "process";
import { createTailStore, TAIL_CHARS, type CachedSession } from "../cache/tail-store";
import { deviceTailStorage, fileTails, memoryTailStorage, PHONE_TAIL_CHARS, STORAGE_REPLICA_CHARS, type TailFiles } from "../cache/tail-storage";
import type { InboxItem, MessageInfo, SessionInfo } from "../types";
import { AWAY_CHARS, MESSAGE_PAGE_SIZE, type SessionTimeline } from "./session-timeline";

const NOW = Date.parse("2026-12-01T12:00:00Z");
const PAGE = /\/session\/[^/]+\/message$/;
const APP = { online: true, networkKind: "wifi", wakeCount: 0 };

/** Holds every message page read until released. */
function holdPages(fake: ReturnType<typeof fixtureTransport>) {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  fake.addRoute(async (call, next) => {
    if (call.method !== "GET" || !PAGE.test(call.path)) return undefined;
    await held;
    return next();
  });
  return release;
}

/** Counts the writes of one chat's page. */
function counted() {
  const storage = memoryTailStorage();
  const writes: string[] = [];
  const setMany = storage.setMany;
  storage.setMany = (values) => {
    writes.push(...Object.keys(values).filter((key) => key.includes(":tail:")));
    return setMany(values);
  };
  return { storage, writes };
}
const tailKey = (id: string) => `opencode-tails:local:tail:${id}`;

/** Opens the idle chat once, so its page is kept, and closes the app. */
async function keepIdleChat(storage: ReturnType<typeof memoryTailStorage>) {
  const { core, host } = await readyFixtureCore({ offlineHost: false, now: NOW, tails: storage }, "the host");
  const timeline = host.openSession(fixtureIds.idle);
  await until(() => timeline.state() === "ready", "the chat");
  const ids = timeline.messages().map((message) => message.id);
  expect(ids.length).toBeGreaterThan(0);
  // Leaving the chat saves its page at once.
  timeline.release();
  await until(() => storage.values.has(tailKey(fixtureIds.idle)), "the kept page");
  core.dispose();
  return ids;
}

test("a chat opened before shows its kept page while the host reads it, after a restart", async () => {
  const storage = memoryTailStorage();
  const ids = await keepIdleChat(storage);

  const core = createFixtureCore({ offlineHost: false, now: NOW, tails: storage });
  const host = core.host("local")!;
  const release = holdPages(fixtureTransport(core));
  // Opened before the catalog arrives: the page shows once the catalog confirms the chat unchanged.
  const timeline = host.openSession(fixtureIds.idle);
  await until(() => timeline.messages().length > 0, "the kept page on screen");
  expect(timeline.state()).toBe("loading");
  expect(timeline.messages().map((message) => message.id)).toEqual(ids.slice(-20));
  // No "Loading conversation": the chat shows its history.
  expect(timeline.syncState()?.status).not.toBe("loading");
  release();
  await until(() => timeline.state() === "ready", "the host's read");
  expect(timeline.messages().map((message) => message.id)).toEqual(ids);
  timeline.release();
  core.dispose();
});

test("a chat changed on the host since shows no kept page, and the page goes", async () => {
  const storage = memoryTailStorage();
  await keepIdleChat(storage);

  const core = createFixtureCore({ offlineHost: false, now: NOW, tails: storage });
  const host = core.host("local")!;
  const fake = fixtureTransport(core);
  const info = fake.sessions.get(fixtureIds.idle)!;
  fake.sessions.set(fixtureIds.idle, { ...info, time: { ...info.time, updated: info.time.updated + 1 } } as SessionInfo);
  const release = holdPages(fake);
  const timeline = host.openSession(fixtureIds.idle);
  await until(() => host.phase() === "ready", "the catalog");
  await until(() => !storage.values.has(tailKey(fixtureIds.idle)), "the stale page dropped");
  expect([timeline.messages().length, timeline.syncState()?.status]).toEqual([0, "loading"]);
  release();
  await until(() => timeline.state() === "ready", "the host's read");
  timeline.release();
  core.dispose();
});

test("a changing chat saves at most every 10 s, and at once when the app goes to the background", async () => {
  const { storage, writes } = counted();
  const { core, host } = await readyFixtureCore({ offlineHost: false, now: NOW, tails: storage }, "the host");
  const timeline = host.openSession(fixtureIds.idle);
  await until(() => timeline.state() === "ready", "the chat");
  // The first read saves after a short quiet.
  await until(() => writes.length === 1, "the first save");
  const prompt = { id: "msg_zz_queued", sessionID: fixtureIds.idle, type: "user", delivery: "queue", time: { created: NOW }, payload: { text: "Later." } };
  timeline.admit(prompt as InboxItem);
  await sleep(400);
  expect(writes).toHaveLength(1);
  core.setAppState({ ...APP, lifecycle: "background" });
  await until(() => writes.length === 2, "the save on backgrounding");
  const kept = JSON.parse(storage.values.get(tailKey(fixtureIds.idle))!) as CachedSession;
  expect(kept.inbox.map((item) => item.id)).toEqual(["msg_zz_queued"]);
  timeline.release();
  core.dispose();
});

/** The fixture host on `storage`, with the chat `id` of `turns` settled turns of `output` characters (the ids, oldest first). */
function hostWith(storage: ReturnType<typeof memoryTailStorage>, id: string, turns: number, output = 40) {
  const core = createFixtureCore({ offlineHost: false, now: NOW, tails: storage });
  const fake = fixtureTransport(core);
  const base = fake.sessions.get(fixtureIds.idle)!;
  const info: SessionInfo = { ...base, id, title: id, time: { ...base.time, created: NOW - 3_600_000 } };
  const messages: MessageInfo[] = [];
  for (let turn = 0; turn < turns; turn++) {
    const at = NOW - 3_600_000 + turn * 60_000;
    const n = String(turn).padStart(4, "0");
    const content = [{ type: "text", text: "x".repeat(output) }];
    messages.push({ id: `msg_${n}a`, type: "user", text: `Turn ${turn}`, time: { created: at } } as MessageInfo);
    messages.push({ id: `msg_${n}b`, type: "assistant", content, time: { created: at + 1000, completed: at + 2000 }, finish: "stop" } as unknown as MessageInfo);
    messages.push({ id: `msg_${n}c`, type: "idle", outcome: "succeeded", time: { created: at + 5000 } } as MessageInfo);
  }
  fake.sessions.set(id, info);
  fake.timelines.set(id, { messages, pending: [], info });
  return { core, host: core.host("local")!, fake, ids: messages.map((message) => message.id) };
}
/** Opens the chat on a first run of the app, which keeps its page, and closes the app. */
async function keepChat(storage: ReturnType<typeof memoryTailStorage>, id: string, turns: number, output?: number) {
  const first = hostWith(storage, id, turns, output);
  await until(() => first.host.phase() === "ready", "the host");
  const timeline = first.host.openSession(id);
  await until(() => timeline.state() === "ready", "the chat");
  timeline.release();
  await until(() => storage.values.has(tailKey(id)), "the kept page");
  first.core.dispose();
}
const pageLimits = (fake: ReturnType<typeof fixtureTransport>, id: string) =>
  fake.calls.filter((call) => PAGE.test(call.path) && call.path.includes(id)).map((call) => call.query?.limit);
const idsOf = (timeline: SessionTimeline) => timeline.messages().map((message) => message.id);

test("a chat reopened unchanged after a restart reads only a one-message check, and pages back without a gap", async () => {
  const storage = memoryTailStorage();
  await keepChat(storage, "ses_kept_long", 40);

  const { core, host, fake, ids } = hostWith(storage, "ses_kept_long", 40);
  await until(() => !!host.session("ses_kept_long"), "the catalog");
  const timeline = host.openSession("ses_kept_long");
  await until(() => timeline.state() === "ready", "the chat");
  expect(idsOf(timeline)).toEqual(ids.slice(-MESSAGE_PAGE_SIZE));
  expect(pageLimits(fake, "ses_kept_long")).toEqual(["1"]);
  expect(timeline.hasOlder()).toBe(true);
  for (let rounds = 0; rounds < 30 && timeline.hasOlder(); rounds++) await timeline.loadOlder();
  expect(idsOf(timeline)).toEqual(ids);
  timeline.release();
  core.dispose();
});

test("a chat reopened changed on the host reads its newest page, though its time.updated did not move", async () => {
  const storage = memoryTailStorage();
  await keepChat(storage, "ses_kept_moved", 40);

  const { core, host, fake, ids } = hostWith(storage, "ses_kept_moved", 40);
  // A reply that no record of the chat's history shows: only its newest message tells.
  const current = fake.timelines.get("ses_kept_moved")!;
  const added = { id: "msg_9999a", type: "user", text: "Newer", time: { created: NOW } } as MessageInfo;
  fake.timelines.set("ses_kept_moved", { ...current, messages: [...current.messages, added] });
  await until(() => !!host.session("ses_kept_moved"), "the catalog");
  const timeline = host.openSession("ses_kept_moved");
  await until(() => timeline.state() === "ready", "the chat");
  expect(pageLimits(fake, "ses_kept_moved")).toEqual(["1", "20"]);
  // The page lands over the kept one.
  expect(idsOf(timeline).slice(-MESSAGE_PAGE_SIZE)).toEqual([...ids, added.id].slice(-MESSAGE_PAGE_SIZE));
  timeline.release();
  core.dispose();
});

test("a chat of big replies keeps its newest messages within 512 KB, and says there are older ones", async () => {
  const storage = memoryTailStorage();
  await keepChat(storage, "ses_kept_big", 30, 100_000);
  const kept = JSON.parse(storage.values.get(tailKey("ses_kept_big"))!) as CachedSession;
  expect(kept.messages.length).toBeLessThan(MESSAGE_PAGE_SIZE);
  expect(kept.messages.reduce((sum, message) => sum + JSON.stringify(message).length, 0)).toBeLessThanOrEqual(AWAY_CHARS);
  expect(kept.hasOlder).toBe(true);

  const { core, host, fake, ids } = hostWith(storage, "ses_kept_big", 30, 100_000);
  await until(() => !!host.session("ses_kept_big"), "the catalog");
  const timeline = host.openSession("ses_kept_big");
  await until(() => timeline.state() === "ready", "the chat");
  expect(idsOf(timeline)).toEqual(ids.slice(-kept.messages.length));
  expect(pageLimits(fake, "ses_kept_big")).toEqual(["1"]);
  timeline.release();
  core.dispose();
});

test("a run's end saves the chat's page at once, with the record the run left, not after the 10 s spacing", async () => {
  const { storage, writes } = counted();
  const { core, host } = await readyFixtureCore({ offlineHost: false, now: NOW, tails: storage }, "the host");
  const timeline = host.openSession(fixtureIds.idle);
  await until(() => timeline.state() === "ready", "the chat");
  await until(() => writes.length === 1, "the first save");
  const before = (JSON.parse(storage.values.get(tailKey(fixtureIds.idle))!) as CachedSession).info.time.updated;
  const fake = fixtureTransport(core);
  fake.emit("session.execution.started", { sessionID: fixtureIds.idle });
  fake.emit("session.execution.succeeded", { sessionID: fixtureIds.idle });
  await until(() => writes.length === 2, "the save at the run's end");
  const kept = JSON.parse(storage.values.get(tailKey(fixtureIds.idle))!) as CachedSession;
  expect(kept.messages.at(-1)?.type).toBe("idle");
  expect(kept.info.time.updated).toBeGreaterThan(before);
  expect(kept.info.time.updated).toBe(host.session(fixtureIds.idle)!.time.updated);
  timeline.release();
  core.dispose();
});

test("a deleted chat loses its kept page", async () => {
  const storage = memoryTailStorage();
  await keepIdleChat(storage);
  const core = createFixtureCore({ offlineHost: false, now: NOW, tails: storage });
  await until(() => core.host("local")!.phase() === "ready", "the host");
  fixtureTransport(core).emit("session.deleted", { sessionID: fixtureIds.idle });
  await until(() => !storage.values.has(tailKey(fixtureIds.idle)), "the page dropped");
  core.dispose();
});

test("changing a host's password or removing it deletes its kept pages", async () => {
  const storage = memoryTailStorage();
  const core = createCore({ persist: false, includeLocal: false, autoConnect: false, tails: { storage } });
  const page = (id: string): CachedSession => ({
    info: { id, projectID: "p", time: { created: 1, updated: 1 }, location: { directory: "/p" }, tokens: {} } as unknown as SessionInfo,
    messages: [{ type: "user", id: `msg_${id}`, text: "Hi", time: { created: 1 } } as unknown as CachedSession["messages"][number]],
    inbox: [],
    hasOlder: false,
  });
  const entry = await core.registry.addRemote({ url: "ws://buildbox.invalid:3737/ws", password: "first" });
  await until(() => !!core.host(entry.id), "the host store");
  const keys = () => [...storage.values.keys()].filter((key) => key.startsWith(`opencode-tails:${entry.id}:`));
  await core.host(entry.id)!.tails!.put([page("ses_a")]);
  // A label change keeps them.
  await core.registry.updateRemote(entry.id, { label: "Build box" });
  expect(keys()).toHaveLength(2);
  await core.registry.updateRemote(entry.id, { password: "second" });
  await until(() => keys().length === 0, "the pages cleared on the password change");

  await core.host(entry.id)!.tails!.put([page("ses_b")]);
  // Another host's pages stay.
  await createTailStore({ storage, key: "other" }).put([page("ses_c")]);
  await core.registry.removeRemote(entry.id);
  await until(() => keys().length === 0, "the pages cleared on removal");
  expect([...storage.values.keys()].some((key) => key.startsWith("opencode-tails:other:"))).toBe(true);
  core.dispose();
});

test("a desktop with no data folder (headless) keeps no pages, so nothing reads, sweeps or logs", () => {
  expect(process.dataDir).toBe(null);
  expect(deviceTailStorage(null, "macos")).toBe(null);
  expect(deviceTailStorage(null, "linux")).toBe(null);
  expect(deviceTailStorage("/data", "macos")?.chars()).toBe(TAIL_CHARS);
  // Phones and the web without a data folder keep theirs in NSH Storage, with a phone's budget.
  expect(deviceTailStorage(null, "ios")?.chars()).toBe(PHONE_TAIL_CHARS);
  expect(deviceTailStorage(null, "web")?.chars()).toBe(PHONE_TAIL_CHARS);
});
/** A fake `fs/promises` for one data folder; `refuse` makes every call fail with that code, as NSH does where files are not granted. */
function fakeFiles(refuse?: string) {
  const files = new Map<string, string>();
  const fail = (code: string, path: string) => Object.assign(new Error(`${code}: ${path}`), { code, path });
  const gate = (path: string) => {
    if (refuse) throw fail(refuse, path);
  };
  const api = {
    mkdir: async (path: string) => gate(path),
    readFile: async (path: string) => {
      gate(path);
      const value = files.get(path);
      if (value === undefined) throw fail("ENOENT", path);
      return value;
    },
    writeFile: async (path: string, data: string) => {
      gate(path);
      files.set(path, data);
    },
    readdir: async (dir: string) => {
      gate(dir);
      const prefix = `${dir}/`;
      return [...files.keys()].filter((path) => path.startsWith(prefix)).map((path) => path.slice(prefix.length));
    },
    unlink: async (path: string) => {
      gate(path);
      if (!files.delete(path)) throw fail("ENOENT", path);
    },
  };
  return { files, api: api as unknown as TailFiles };
}

const STORED_PAGE = JSON.stringify({ info: { id: "ses_1" } });

test("a phone keeps its pages in files with the Mac's budget, and the pages Storage kept move over", async () => {
  expect(deviceTailStorage("/data", "android")!.chars()).toBe(TAIL_CHARS);
  const storage = memoryTailStorage();
  storage.values.set("opencode-tails:h1:tail:ses_1", STORED_PAGE);
  storage.values.set("opencode-replica:h1:data", "{}");
  storage.values.set("settings:theme", "dark");
  const { files, api } = fakeFiles();
  const device = fileTails({ dir: "/data/opencode-tails", files: api, storage });
  expect([...(await device.storage.getAllKeys())].sort()).toEqual(["opencode-replica:h1:data", "opencode-tails:h1:tail:ses_1"]);
  expect([...storage.values.keys()]).toEqual(["settings:theme"]);
  expect(await device.storage.getItem("opencode-tails:h1:tail:ses_1")).toBe(STORED_PAGE);
  expect(files.size).toBe(2);
  expect(device.chars()).toBe(TAIL_CHARS);
});

test("a phone whose files refuse a call moves to Storage with a phone's budget and keeps its pages", async () => {
  const storage = memoryTailStorage();
  storage.values.set("opencode-tails:h1:tail:ses_1", STORED_PAGE);
  const device = fileTails({
    dir: "/data/opencode-tails",
    files: fakeFiles("ERR_FEATURE_UNAVAILABLE_ON_PLATFORM").api,
    storage,
  });
  expect(await device.storage.getItem("opencode-tails:h1:tail:ses_1")).toBe(STORED_PAGE);
  expect(device.chars()).toBe(PHONE_TAIL_CHARS);
  expect(device.replicaChars()).toBe(STORAGE_REPLICA_CHARS);
  await device.storage.setMany({ "opencode-tails:h1:tail:ses_2": "{}" });
  expect(storage.values.get("opencode-tails:h1:tail:ses_2")).toBe("{}");
});
