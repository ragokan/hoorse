// A store that lives through drops, replays, restarts and failed reads ends where one that reads the host now does.
// Random, but seeded: a failure names its seed. Rules with a cause of their own are in startup-round-trip.test.ts.
import { effect, untracked } from "nsh";
import { expect, test } from "nsh/test";
import { buildFixture, FakeLink, FakeTransport, fixtureIds, FOLDERS } from "../fixtures";
import { sleep, testSession } from "../fixtures/test-helpers";
import type { HostEntry } from "../hosts/registry";
import type { FormInfo } from "../types";
import { HostStatuses } from "./host-status";
import { HostStore } from "./host-store";

/** A few for every run of the suite; 600, with the timeout below raised, for a sweep. */
const SEEDS = 12;
const STEPS = 30;

function random(seed: number) {
  let state = seed * 7919 + 1;
  const next = () => (state = (state * 48271) % 2147483647) / 2147483647;
  return { below: (n: number) => Math.floor(next() * n), chance: (p: number) => next() < p, pick: <T,>(list: Iterable<T>): T | undefined => ((all) => all[Math.floor(next() * all.length)])([...list]) };
}
type Random = ReturnType<typeof random>;

function connectTo(fake: FakeTransport, status: "online" | "offline") {
  const entry: HostEntry = { id: "local", kind: "local", label: "studio", url: "ws://127.0.0.1:3737/ws" };
  const link = new FakeLink(fake, { status, localServerId: fake.serverId });
  const host = new HostStore("local", () => entry, link);
  // As the sidebar does: a failed chat's usage limit and a folder's project are read because a row shows them.
  effect(() => void host.statuses.current());
  effect(() => host.sessions().forEach((session) => void (session.time.archived || host.folderIdentity(session.location.directory))));
  return { link, host };
}

/** Half the failed chats stopped at a usage limit. */
function usageLimits(fake: FakeTransport) {
  const created = Date.now();
  fake.addRoute((call) => {
    const id = /^\/api\/session\/([^/]+)\/message$/.exec(call.path)?.[1];
    if (!id || call.query?.type !== "idle") return undefined;
    const message = id.length % 2 ? "cc-proxy: all accounts are spent; retry in 600 seconds" : "boom";
    const idle = { id: `msg_idle_${id}`, type: "idle", outcome: "failed", error: { type: "provider.unknown", message }, time: { created } };
    return { status: 200, headers: { "content-type": "application/json" }, body: { encoding: "json", data: { data: [idle], cursor: {} } } };
  });
}

/** What people and other clients do on the host: its state changes, and it says so the way OpenCode and the plugin do. */
function change(fake: FakeTransport, { below, chance, pick }: Random, n: number) {
  const id = pick(fake.sessions.keys());
  if (!id) return;
  const sessionID = id;
  /** A run's end, and with it what it asked for: OpenCode drops its permissions without a reply. */
  const end = (type: string, sessionID: string) => {
    fake.permissions = fake.permissions.filter((request) => request.sessionID !== sessionID);
    fake.emit(type, { sessionID, reason: "user" });
  };
  const answer = (form: FormInfo | undefined) => {
    fake.forms = fake.forms.filter((entry) => entry !== form);
    if (form) fake.emit("form.replied", { sessionID: form.sessionID, id: form.id });
  };
  /** A session leaves with its subagents, each with an event of its own, once its run and its questions ended. */
  const leave = (type: string, id: string) => {
    for (const child of [...fake.sessions.values()]) if (child.parentID === id) leave(type, child.id);
    end("session.execution.interrupted", id);
    for (const form of fake.forms.filter((entry) => entry.sessionID === id)) answer(form);
    const session = fake.sessions.get(id)!;
    fake.sessions.delete(id);
    const { created } = fake.emit(type, { sessionID: id });
    if (type === "session.archived") fake.archived.set(id, { ...session, time: { ...session.time, archived: created } });
  };
  const changes: (() => void)[] = [
    () => fake.emit("session.renamed", { sessionID, title: `Renamed ${n}` }),
    () => fake.emit("session.viewed", { sessionID }),
    () => !fake.active.has(id) && fake.emit("session.execution.started", { sessionID }),
    () => {
      const running = pick(fake.active);
      if (!running) return;
      fake.emit("session.usage.updated", { sessionID: running, cost: n, tokens: { input: n, output: 1, reasoning: 0, cache: { read: 0, write: 0 } } });
      end(chance(0.5) ? "session.execution.succeeded" : "session.execution.failed", running);
    },
    () => {
      fake.sessions.set(`ses_new_${n}`, testSession(`ses_new_${n}`, { time: { created: Date.now(), updated: Date.now() }, location: { directory: FOLDERS.harbor }, ...(chance(0.5) ? { parentID: id } : {}) }));
      fake.emit("session.created", { sessionID: `ses_new_${n}` });
    },
    () => leave("session.deleted", id),
    () => leave("session.archived", id),
    () => {
      const archived = pick(fake.archived.values());
      if (!archived || (archived.parentID && fake.archived.has(archived.parentID))) return;
      fake.archived.delete(archived.id);
      if (chance(0.5)) return void fake.emit("session.deleted", { sessionID: archived.id });
      const { archived: _, ...time } = archived.time;
      fake.sessions.set(archived.id, { ...archived, time });
      fake.emit("session.unarchived", { sessionID: archived.id });
    },
    () => {
      const request = { id: `per_${n}`, sessionID, action: "shell", resources: ["ls"], metadata: {} };
      fake.permissions = [...fake.permissions, request];
      fake.emit("permission.asked", request);
    },
    () => {
      const request = pick(fake.permissions);
      fake.permissions = fake.permissions.filter((entry) => entry !== request);
      if (request) fake.emit("permission.replied", { sessionID: request.sessionID, requestID: request.id, reply: "once" });
    },
    () => void fake.askQuestion(id),
    () => answer(pick(fake.forms)),
    () => void fake.startBackgroundShell(id),
    () => {
      const job = pick(fake.jobs);
      if (job) fake.stopBackgroundShell(job.id);
    },
    () => fake.setPins(chance(0.5) ? [{ sessionID, pinnedAt: n }] : []),
    () => void fake.createWorktree("prj_harbor", `made-${n}`),
    // These two have no event.
    () => fake.setFolderMissing(FOLDERS.auroraWorktree, chance(0.5)),
    () => void (fake.hiddenProjectIDs = chance(0.5) ? ["prj_lab"] : []),
  ];
  changes[below(changes.length)]!();
}

const byID = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : 1);
const ids = (list: readonly { id: string }[]) => list.map((entry) => entry.id).sort();

/** A row's status everywhere it shows. */
function shownStatuses(host: HostStore, statuses: HostStatuses) {
  const snapshot = statuses.current();
  const rows = (nodes: ReturnType<HostStatuses["tree"]>): string[] => nodes.flatMap((node) => [`${node.session.id} ${snapshot.bucket(node)} ${snapshot.subtreeWorking(node.session.id)}`, ...rows(node.children)]);
  return { rows: rows(statuses.tree()).sort(), settled: host.sessions().filter((session) => !session.time.archived).map((session) => `${session.id} ${snapshot.settled([session])[0]}`).sort() };
}

function shown(host: HostStore) {
  return untracked(() => {
    const sessions = host.sessions().filter((session) => !session.time.archived);
    return {
      phase: host.phase(),
      sessions: [...sessions].sort(byID),
      busy: ids(sessions.filter((session) => host.sessionStatus(session.id)?.type === "busy")),
      cards: sessions.flatMap((session) => [...host.sessionPermissions(session.id), ...host.sessionForms(session.id)]).sort(byID),
      limits: sessions.map((session) => [session.id, host.sessionUsageLimit(session.id)]).sort(),
      jobs: ids(host.runningJobs()),
      pins: sessions.filter((session) => host.sessionPinnedAt(session.id) !== null).map((session) => session.id).sort(),
      projects: [...host.projects()].sort(byID),
      hidden: host.hiddenProjectIDs(),
      folders: [...new Set(sessions.map((session) => session.location.directory))].sort().map((directory) => [directory, host.folderIdentity(directory)]),
      archived: [...new Set([...ids(host.archivedSessions() ?? []), ...ids(host.sessions().filter((session) => session.time.archived))])].sort(),
      statuses: shownStatuses(host, host.statuses),
    };
  });
}

async function run(seed: number) {
  const random_ = random(seed);
  const { below, chance, pick } = random_;
  const fake = new FakeTransport(buildFixture(Date.now()), { streamDelayMs: 1 });
  let connection = 0;
  let out = 0;
  // A failed read makes the next reconnect read everything, so most sequences have none: theirs live on the replay.
  let failing = chance(0.25);
  // Every call takes its time, and is lost with the connection it was made on.
  const stopWire = fake.addRoute(async (_, next) => {
    const made = connection;
    const lost = () => {
      if (made !== connection || !(connection % 2)) throw new Error("connection lost");
    };
    out++;
    try {
      await sleep(below(8));
      lost();
      if (failing && chance(0.03)) throw new Error("timed out");
      const answer = JSON.parse(JSON.stringify(await next())) as Awaited<ReturnType<typeof next>>;
      await sleep(below(8));
      lost();
      return answer;
    } finally {
      out--;
    }
  });
  usageLimits(fake);
  const { link, host } = connectTo(fake, "offline");
  const quiet = async (ms = 300) => {
    for (let still = 0; still < ms; still = out ? 0 : still + 10) await sleep(10);
  };
  let missed = 0;
  const up = (replayed: boolean) => {
    connection++;
    fake.setEventsState({ status: "subscribing" });
    link.setStatus("online");
    fake.setEventsState({ status: "live" });
    fake.frame(replayed ? { type: "resumed" } : { type: "reset", reason: "reconnect" });
    if (replayed) for (const event of fake.emitted.slice(missed)) fake.frame({ type: "event", event });
  };
  const down = () => {
    connection++;
    fake.frame({ type: "disconnected" });
    fake.setEventsState({ status: "disconnected" });
    link.setStatus("offline");
    missed = fake.emitted.length;
  };
  up(false);
  if (chance(0.8)) await quiet();
  if (chance(0.7)) await host.loadArchived().catch(() => {});
  const timeline = host.openSession(pick([fixtureIds.idle, fixtureIds.working, fixtureIds.needsPermission])!);
  for (let step = 0; step < STEPS; step++) {
    if (chance(0.12)) {
      if (!(connection % 2)) up(chance(0.9));
      else {
        if (chance(0.7)) await quiet(chance(0.5) ? 60 : 250);
        down();
      }
    }
    else if (connection % 2 && chance(0.04)) fake.frame({ type: "reset", reason: "restart" });
    else change(fake, random_, step);
    untracked(() => expect({ seed, step, ...shownStatuses(host, host.statuses) }).toEqual({ seed, step, ...shownStatuses(host, new HostStatuses(host)) }));
    if (chance(0.5)) await sleep(below(25));
  }
  failing = false;
  if (!(connection % 2)) up(true);
  await quiet();
  // What has no event is found at the next reconnect.
  down();
  up(true);
  await quiet();
  timeline.release();
  const lived = shown(host);
  const archiveRead = host.archivedSessions() !== undefined;
  host.dispose();
  stopWire();
  const fresh = connectTo(fake, "online").host;
  await sleep(50);
  if (archiveRead) await fresh.loadArchived();
  while (fresh.foldersLoading() || fresh.runningJobs().length !== fake.jobs.length || !fresh.doneSupported()) await sleep(10);
  await sleep(100);
  const now = shown(fresh);
  fresh.dispose();
  expect({ seed, ...lived, ...(archiveRead ? {} : { archived: [] }) }).toEqual({ seed, ...now, ...(archiveRead ? {} : { archived: [] }) });
}

test(`${SEEDS} random sequences end as a fresh read of the host does`, async () => {
  for (let from = 0; from < SEEDS; from += 20) await Promise.all(Array.from({ length: Math.min(20, SEEDS - from) }, (_, at) => run(from + at)));
}, 60_000);