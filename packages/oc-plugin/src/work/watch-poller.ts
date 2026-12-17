// The watch poller: every WATCH.pollMs it reads every watched ref of the host (one `gh api graphql`
// per repository), folds what changed into each ref's state, and sends one synthetic message per
// ref per WATCH.minGapMs into the session that linked it. One per process; harmless without gh.
// Contract: INTERFACES.md sections 12.3-12.5.
import type { SessionInfo, SessionSyntheticInput } from "@opencode/client";
import type { Context } from "@opencode/plugin/promise/plugin";
import { createHash, randomUUID } from "node:crypto";
import { Effect } from "effect";
import { isNativeError, isSessionNotFound } from "../delegation/native-errors";
import { automaticInput } from "../runtime/input-provenance";
import { ownService, OwnServiceError } from "../runtime/own-service";
import { reportProblemOnce } from "../runtime/problems";
import { scopedPromise } from "../runtime/promise";
import { pluginService } from "../runtime/service";
import { serviceRole } from "../runtime/service-role";
import { FAILURE_BACKOFF_MS } from "./cache";
import { ghStatus as realGhStatus } from "./gh";
import { WorkError } from "./ops";
import { sameRef } from "./refs";
import { readWork, WATCH, type GhStatus, type WatchEvent } from "./shared";
import { diffSnapshots, hasChanges, limitChanges, mergeChanges } from "./watch-diff";
import { readWatched, type WatchedRead } from "./watch-graphql";
import { watchIndex, type WatchEntry, type WatchIndex } from "./watch-index";
import { watchDescription, watchMessage, watchMetadata } from "./watch-message";
import {
  claimSend,
  completeSend,
  emptyWatchState,
  releaseClaim,
  watchStateKey,
  watchStateStore,
  type WatchClaim,
  type WatchState,
  type WatchStateStore,
} from "./watch-state";
import { applyWorkOps } from "./writer";

/** Consecutive polls an item may be answered with null before the watch ends. */
export const MAX_MISSES = 10;
/**
 * An index entry this young may be ahead of its record: the writer sets the entry before it writes the
 * record, so the poller leaves it alone until the record holds it or the window is over.
 */
export const ENTRY_GRACE_MS = 30_000;
/** The longest the loop waits after a failure. */
export const MAX_BACKOFF_MS = 5 * 60_000;
/** A claim older than this belongs to a sender that died. */
export const CLAIM_TTL_MS = 90_000;
/** Wait for a competing poller's claim to land before reading the reservation back. */
export const SETTLE_MS = 250;
/** The first tick waits for the service to register. */
export const START_DELAY_MS = 10_000;
/** One tick, reads and sends together, is cut off after this. */
export const TICK_BUDGET_MS = 120_000;

/** What the poller uses of the own-service client; the real client satisfies it. */
export interface WatchClient {
  session: {
    get(
      input: { sessionID: string },
      options?: { signal?: AbortSignal },
    ): Promise<Pick<SessionInfo, "id" | "metadata" | "revert" | "time">>;
    synthetic(input: SessionSyntheticInput, options?: { signal?: AbortSignal }): Promise<unknown>;
    inbox: {
      list(
        input: { sessionID: string },
        options?: { signal?: AbortSignal },
      ): Promise<readonly { id: string }[]>;
    };
    message: {
      get(
        input: { sessionID: string; messageID: string },
        options?: { signal?: AbortSignal },
      ): Promise<unknown>;
    };
  };
  request<T>(method: string, path: string, options?: { signal?: AbortSignal }): Promise<T>;
}

export interface WatchPollerDeps {
  index: WatchIndex;
  states: WatchStateStore;
  /** The own-service client; rejects while the service is not this process's. */
  client(): Promise<WatchClient>;
  ghStatus(signal?: AbortSignal): Promise<GhStatus>;
  read(refs: string[], signal?: AbortSignal): Promise<WatchedRead>;
  /** Clear the record's watch on a ref: the `work.watch` op with `[]`. */
  clearWatch(sessionID: string, ref: string, signal?: AbortSignal): Promise<void>;
  now(): number;
  /** Resolves after `ms`, or early when `signal` aborts. */
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
  /** A poll problem worth a warning. Called with a short fixed message. */
  report?(message: string): void;
  /** Names this poller in send reservations. */
  owner?: string;
  pollMs?: number;
  minGapMs?: number;
  settleMs?: number;
  claimTtlMs?: number;
  startDelayMs?: number;
}

export interface TickResult {
  /** The tick read GitHub and every repository failed: the loop backs off. */
  failed: boolean;
  /** gh is missing or signed out: nothing was read. */
  paused: boolean;
  /** The own service was not reachable: nothing was done. */
  idle: boolean;
  read: number;
  sent: number;
}

interface Live {
  entry: WatchEntry;
}

type Delivery = "sent" | "held" | "gone" | "archived" | "failed" | "unknown";

const entryKey = (entry: { sessionID: string; ref: string }) =>
  watchStateKey(entry.sessionID, entry.ref);

function sameEvents(a: readonly WatchEvent[], b: readonly WatchEvent[]): boolean {
  return a.length === b.length && a.every((event) => b.includes(event));
}

/** Whether the record's link carries the watch the entry describes. */
function holds(
  link: { kind: string; watch?: readonly WatchEvent[] } | undefined,
  entry: WatchEntry,
) {
  return !!link?.watch?.length && link.kind === entry.kind && sameEvents(link.watch, entry.events);
}

function messageId(sessionID: string, ref: string, at: number): string {
  const hash = createHash("sha256").update(`watch/${sessionID}/${ref.toLowerCase()}/${at}`);
  return `msg_${hash.digest("hex").slice(0, 26)}`;
}

/** Whether a message with this id is in the session's inbox or history. */
async function probe(
  client: WatchClient,
  sessionID: string,
  id: string,
  signal?: AbortSignal,
): Promise<"present" | "absent" | "unknown"> {
  try {
    const inbox = await client.session.inbox.list({ sessionID }, { signal });
    if (inbox.some((item) => item.id === id)) return "present";
  } catch {
    return "unknown";
  }
  try {
    await client.session.message.get({ sessionID, messageID: id }, { signal });
    return "present";
  } catch (error) {
    return isNativeError(error, "MessageNotFoundError") ? "absent" : "unknown";
  }
}

export function createWatchPoller(deps: WatchPollerDeps) {
  const pollMs = deps.pollMs ?? WATCH.pollMs;
  const minGapMs = deps.minGapMs ?? WATCH.minGapMs;
  const settleMs = deps.settleMs ?? SETTLE_MS;
  const claimTtlMs = deps.claimTtlMs ?? CLAIM_TTL_MS;
  const startDelayMs = deps.startDelayMs ?? START_DELAY_MS;
  const owner = deps.owner ?? randomUUID();
  const report = (message: string) => deps.report?.(message);
  const { index, states } = deps;

  async function drop(entry: { sessionID: string; ref: string }) {
    await index.remove(entry.sessionID, entry.ref);
    await states.remove(entry.sessionID, entry.ref);
  }

  async function dropSession(sessionID: string) {
    await index.removeSession(sessionID);
    await states.removeSession(sessionID);
  }

  /**
   * A session was archived: its watches stop, and so does the record's claim of them, so the card does
   * not keep showing "Watching". Best effort: the record is not worth failing a tick over. Nothing
   * resumes on an unarchive; the agent re-arms a watch with edit_work_items.
   */
  async function dropArchived(sessionID: string, refs: readonly string[], signal?: AbortSignal) {
    for (const ref of refs)
      await deps
        .clearWatch(sessionID, ref, signal)
        .catch(() => report("An archived session's watch could not be cleared from its record"));
    await dropSession(sessionID);
  }

  /** Whether the entry was set so recently that its record write may not have landed. */
  function isYoung(entry: WatchEntry): boolean {
    const age = deps.now() - entry.since;
    return age < ENTRY_GRACE_MS && age > -ENTRY_GRACE_MS;
  }

  /**
   * The entries whose session still holds the watch. A session that is gone or archived loses all of
   * its entries; an entry the record no longer holds, or holds with other events, is repaired from the
   * record (the record is the truth), unless the entry is younger than ENTRY_GRACE_MS: then it is left
   * alone, neither polled nor touched. A session that cannot be read this tick keeps its entries but is
   * left alone.
   */
  async function reconcile(
    entries: readonly WatchEntry[],
    client: WatchClient,
    signal?: AbortSignal,
  ): Promise<{ live: Live[]; kept: Set<string> }> {
    const bySession = new Map<string, WatchEntry[]>();
    for (const entry of entries)
      bySession.set(entry.sessionID, [...(bySession.get(entry.sessionID) ?? []), entry]);
    const live: Live[] = [];
    const kept = new Set<string>();
    for (const [sessionID, group] of bySession) {
      let session: Awaited<ReturnType<WatchClient["session"]["get"]>>;
      try {
        session = await client.session.get({ sessionID }, { signal });
      } catch (error) {
        signal?.throwIfAborted();
        if (isSessionNotFound(error)) await dropSession(sessionID);
        else for (const entry of group) kept.add(entryKey(entry));
        continue;
      }
      if (session.time.archived !== undefined) {
        await dropArchived(
          sessionID,
          group.map((entry) => entry.ref),
          signal,
        );
        continue;
      }
      const record = readWork(session);
      for (const entry of group) {
        const link = record?.links.find((candidate) => sameRef(candidate.ref, entry.ref));
        // The record does not hold this entry (yet), and the entry is new: its write may be on its way.
        if (!holds(link, entry) && isYoung(entry)) {
          kept.add(entryKey(entry));
          continue;
        }
        if (!link?.watch?.length) {
          await drop(entry);
          continue;
        }
        let current = entry;
        if (link.kind !== entry.kind || !sameEvents(link.watch, entry.events)) {
          current = { ...entry, kind: link.kind, events: link.watch };
          await index
            .set(current)
            .catch(() => report("A watch could not be repaired in the index"));
        }
        kept.add(entryKey(entry));
        live.push({ entry: current });
      }
    }
    return { live, kept };
  }

  /** A claim of a sender that did not finish: it sent (finish it) or it did not (give the window back). */
  async function recoverClaim(client: WatchClient, state: WatchState, signal?: AbortSignal) {
    const claim = state.claim;
    if (!claim || deps.now() - claim.at < claimTtlMs) return;
    const found = await probe(client, state.sessionID, claim.id, signal);
    if (found === "present")
      await completeSend(states, state.sessionID, state.ref, claim, deps.now());
    else if (found === "absent")
      await releaseClaim(states, state.sessionID, state.ref, claim, deps.now());
  }

  /**
   * Fold one poll's answer for a ref into its state: a reading's changes wait for the send window, a
   * definite miss (the repository answered null for it) is counted, and anything else (the read failed,
   * the repository did not answer) leaves the state as it is.
   */
  async function fold(entry: WatchEntry, read: WatchedRead) {
    const key = entry.ref.toLowerCase();
    const reading = read.readings.get(key);
    if (!reading && !read.missing.has(key)) return;
    const now = deps.now();
    await states.update(entry.sessionID, entry.ref, (current) => {
      const state = current ?? emptyWatchState(entry, now);
      // A send is in progress, or the watch is ending: leave the state as it is.
      if (state.claim || state.terminal) return undefined;
      if (!reading) {
        const misses = state.misses + 1;
        if (misses < MAX_MISSES) return { ...state, misses, updated: now };
        return {
          ...state,
          misses,
          pending: mergeChanges(state.pending, { gone: true }),
          terminal: "gone",
          updated: now,
        };
      }
      const diff = diffSnapshots(state.snapshot, reading.snapshot, entry.events, read.viewer);
      return {
        ...state,
        kind: entry.kind,
        url: reading.url,
        snapshot: reading.snapshot,
        pending: mergeChanges(state.pending, diff.changes),
        terminal: diff.terminal,
        misses: 0,
        updated: now,
      };
    });
  }

  /** The watch is over (merged or closed, and everything it had to say is delivered). */
  async function end(entry: { sessionID: string; ref: string }, signal?: AbortSignal) {
    try {
      await deps.clearWatch(entry.sessionID, entry.ref, signal);
    } catch (error) {
      signal?.throwIfAborted();
      // A refused clear (the ref is no longer linked) leaves nothing to clear; any other failure is
      // retried on the next tick, with the state kept so nothing is read or sent twice.
      if (!(error instanceof WorkError)) {
        report("A finished watch could not be cleared from its session");
        return;
      }
    }
    await drop(entry);
  }

  /** Take a queued message back out of an inbox (best effort). */
  async function unqueue(client: WatchClient, sessionID: string, id: string, signal?: AbortSignal) {
    const path = `/api/session/${encodeURIComponent(sessionID)}/inbox/${encodeURIComponent(id)}`;
    await client
      .request("DELETE", path, { signal })
      .catch(() => report("A watch message could not be taken back"));
  }

  /** Write the message into the session's inbox without waking it. */
  async function writeQueued(
    client: WatchClient,
    input: SessionSyntheticInput,
    signal?: AbortSignal,
  ): Promise<"written" | "gone" | "failed" | "unknown"> {
    try {
      await client.session.synthetic(input, { signal });
      return "written";
    } catch (error) {
      signal?.throwIfAborted();
      // The write may have landed even though it reported an error: ask before deciding.
      const found = await probe(client, input.sessionID, input.id ?? "", signal);
      if (found === "present") return "written";
      if (found === "unknown") return "unknown";
      return isSessionNotFound(error) ? "gone" : "failed";
    }
  }

  /**
   * Send one state's pending changes into its session: queued behind a running turn, waking an idle
   * session, never while a rewind is staged. Written without waking first, then woken when the session
   * is still there and neither archived nor rewinding, as peer_send does.
   */
  async function deliver(
    client: WatchClient,
    entry: WatchEntry,
    state: WatchState,
    claim: WatchClaim,
    signal?: AbortSignal,
  ): Promise<Delivery> {
    const changes = limitChanges(state.pending, entry.events);
    const text = watchMessage({ ref: entry.ref, kind: entry.kind, url: state.url, changes });
    if (text === null) return "failed";
    const sessionID = entry.sessionID;
    const check = () =>
      client.session.get({ sessionID }, { signal }).then(
        (session) => session,
        (error: unknown) => {
          signal?.throwIfAborted();
          return isSessionNotFound(error) ? null : undefined;
        },
      );
    const before = await check();
    if (before === null) return "gone";
    if (before === undefined) return "failed";
    if (before.time.archived !== undefined) return "archived";
    if (before.revert) return "held";
    const input: SessionSyntheticInput = {
      sessionID,
      id: claim.id,
      text,
      description: watchDescription(entry.ref),
      // The input marker keeps this out of "new human work" (budgets, peer authorization).
      metadata: {
        ...automaticInput("watch"),
        ...watchMetadata({ sessionID, ref: entry.ref, events: entry.events }),
      },
      delivery: "queue",
      resume: false,
    };
    const written = await writeQueued(client, input, signal);
    if (written !== "written") return written;
    const after = await check();
    if (after === null) return "gone";
    if (after?.time.archived !== undefined) {
      await unqueue(client, sessionID, claim.id, signal);
      return "archived";
    }
    // A rewind staged since the check holds the queued message natively; waking it is not ours to force.
    if (after && !after.revert) {
      await client.session
        .synthetic({ ...input, resume: true }, { signal })
        .catch(() => report("A watch message was queued but its session could not be woken"));
    }
    return "sent";
  }

  async function send(client: WatchClient, entry: WatchEntry, signal?: AbortSignal) {
    const now = deps.now();
    const due = (state: WatchState) =>
      hasChanges(limitChanges(state.pending, entry.events)) && now - state.lastSentAt >= minGapMs;
    const { result, claim } = await claimSend(states, entry.sessionID, entry.ref, {
      owner,
      id: messageId(entry.sessionID, entry.ref, now),
      now,
      settle: () => deps.sleep(settleMs, signal),
      due,
    });
    if (result !== "claimed" || !claim) return false;
    const state = await states.get(entry.sessionID, entry.ref);
    if (!state) return false;
    const outcome = await deliver(client, entry, state, claim, signal);
    if (outcome === "sent") {
      const after = await completeSend(states, entry.sessionID, entry.ref, claim, deps.now());
      if (after?.terminal) await end(entry, signal);
      return true;
    }
    if (outcome === "archived") {
      const refs = (await index.list()).filter((item) => item.sessionID === entry.sessionID);
      await dropArchived(
        entry.sessionID,
        refs.map((item) => item.ref),
        signal,
      );
    } else if (outcome === "gone") await dropSession(entry.sessionID);
    else if (outcome === "held" || outcome === "failed")
      await releaseClaim(states, entry.sessionID, entry.ref, claim, deps.now());
    // "unknown" keeps the claim: the next tick that finds it stale asks the session whether it landed.
    return false;
  }

  /** Read GitHub for the refs that are still watched and fold the readings into their states. */
  async function poll(live: readonly Live[], result: TickResult, signal?: AbortSignal) {
    const refs: string[] = [];
    for (const { entry } of live) {
      const state = await states.get(entry.sessionID, entry.ref);
      if (!state?.terminal) refs.push(entry.ref);
    }
    if (refs.length === 0) return;
    if ((await deps.ghStatus(signal)) !== "ok") {
      result.paused = true;
      return;
    }
    const read = await deps.read(refs, signal);
    result.read = read.readings.size;
    for (const { entry } of live) await fold(entry, read);
    if (read.attempted === 0 || read.failures.length < read.attempted) return;
    // Every repository failed. A gh that is missing or signed out is a pause, anything else a failure.
    result.paused = read.failures.every(
      (failure) => failure.reason === "missing" || failure.reason === "signed-out",
    );
    result.failed = !result.paused;
    if (result.failed) report("GitHub could not be read for the watched items");
  }

  /** Send what is due and end the watches that finished. */
  async function deliverDue(client: WatchClient, live: readonly Live[], signal?: AbortSignal) {
    let sent = 0;
    for (const { entry } of live) {
      const state = await states.get(entry.sessionID, entry.ref);
      if (!state) continue;
      if (hasChanges(limitChanges(state.pending, entry.events))) {
        if (await send(client, entry, signal)) sent++;
      } else if (state.terminal && !state.claim) await end(entry, signal);
    }
    return sent;
  }

  async function tick(signal?: AbortSignal): Promise<TickResult> {
    const result: TickResult = { failed: false, paused: false, idle: false, read: 0, sent: 0 };
    const entries = await index.list();
    if (entries.length === 0) {
      for (const state of await states.list()) await states.remove(state.sessionID, state.ref);
      return result;
    }
    let client: WatchClient;
    try {
      client = await deps.client();
    } catch (error) {
      if (!(error instanceof OwnServiceError)) throw error;
      result.idle = true;
      return result;
    }
    const { live, kept } = await reconcile(entries, client, signal);
    for (const state of await states.list())
      if (!kept.has(entryKey(state))) await states.remove(state.sessionID, state.ref);
    for (const { entry } of live) {
      const state = await states.get(entry.sessionID, entry.ref);
      if (state?.claim) await recoverClaim(client, state, signal);
    }
    await poll(live, result, signal);
    result.sent = await deliverDue(client, live, signal);
    return result;
  }

  /** Tick forever: the poll interval, or the failure backoff, between ticks; never throws. */
  async function run(signal: AbortSignal): Promise<void> {
    let failures = 0;
    await deps.sleep(startDelayMs, signal);
    while (!signal.aborted) {
      let failed = false;
      try {
        const budget = AbortSignal.any([signal, AbortSignal.timeout(TICK_BUDGET_MS)]);
        failed = (await tick(budget)).failed;
      } catch (error) {
        if (signal.aborted) return;
        failed = true;
        report(`A watch poll failed (${error instanceof Error ? error.name : "error"})`);
      }
      failures = failed ? failures + 1 : 0;
      const delay =
        failures === 0
          ? pollMs
          : Math.min(MAX_BACKOFF_MS, FAILURE_BACKOFF_MS * 2 ** (failures - 1));
      await deps.sleep(delay, signal);
    }
  }

  return { tick, run };
}

export type WatchPoller = ReturnType<typeof createWatchPoller>;

// ---- the process's poller ----

function numberFromEnv(name: string): number | undefined {
  const value = Number(process.env[name]);
  return Number.isFinite(value) &&
    value >= 0 &&
    process.env[name] !== undefined &&
    process.env[name] !== ""
    ? value
    : undefined;
}

/** Sleeps that never keep the process alive and end early when `signal` aborts. */
function unrefSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    timer.unref();
    signal?.addEventListener("abort", done, { once: true });
  });
}

export type WatchStorage = Pick<Context, "storage">;

/** The poller's deps over the real own service, gh and writer. */
export function realWatchDeps(storage: WatchStorage): WatchPollerDeps {
  return {
    index: watchIndex(storage),
    states: watchStateStore(storage),
    client: () => ownService(),
    ghStatus: realGhStatus,
    read: (refs, signal) => readWatched(refs, { signal }),
    clearWatch: async (sessionID, ref, signal) => {
      // With storage, the writer takes the ref out of the watch index in the same step.
      await applyWorkOps(
        sessionID,
        [{ op: "work.watch", ref, watch: [] }],
        signal,
        storage.storage,
      );
    },
    now: Date.now,
    sleep: unrefSleep,
    report: (message) => {
      reportProblemOnce({ code: "work.watch_poll", message }, 10 * 60_000);
    },
    // Test-only, not settings (and not documented): the e2e shortens the loop and the send window
    // through these four variables, as it shortens the link cache.
    pollMs: numberFromEnv("OPENCODE_IMPROVED_WATCH_POLL_MS"),
    minGapMs: numberFromEnv("OPENCODE_IMPROVED_WATCH_GAP_MS"),
    startDelayMs: numberFromEnv("OPENCODE_IMPROVED_WATCH_START_MS"),
    settleMs: numberFromEnv("OPENCODE_IMPROVED_WATCH_SETTLE_MS"),
  };
}

const pollerKey = Symbol.for("opencode-improved.work.watch-poller.v1");
interface Running {
  /** The storages of the Locations that started it, newest last; the loop uses the newest. */
  holders: Set<{ storage: WatchStorage["storage"] }>;
  stop(): void;
}
const globals = globalThis as typeof globalThis & { [pollerKey]?: Running };

/**
 * Start this process's poller, once, on the service that owns the process. Every Location calls it;
 * the poller stops when the last of them releases it (or the plugin service shuts down). Returns the
 * release. Harmless without gh or git, and never throws.
 */
export function startWatchPoller(ctx: WatchStorage): () => void {
  if (serviceRole(process.argv) !== "owner") return () => undefined;
  const holder = { storage: ctx.storage };
  let running = globals[pollerKey];
  if (!running) {
    const holders = new Set<{ storage: WatchStorage["storage"] }>();
    // The newest Location's storage: an older one may be on its way out.
    const current = (): WatchStorage => ({ storage: [...holders].at(-1)!.storage });
    const storage: WatchStorage["storage"] = {
      get: (key) => current().storage.get(key),
      set: (key, value) => current().storage.set(key, value),
      remove: (key) => current().storage.remove(key),
      scan: (options) => current().storage.scan(options),
    };
    const controller = new AbortController();
    const poller = createWatchPoller(realWatchDeps({ storage }));
    running = { holders, stop: () => controller.abort() };
    holders.add(holder);
    try {
      pluginService().fork(
        scopedPromise((owned) => poller.run(AbortSignal.any([owned, controller.signal]))).pipe(
          Effect.catch(() => Effect.void),
        ),
      );
    } catch {
      // The plugin service is shutting down: there is nothing to start.
      return () => undefined;
    }
    globals[pollerKey] = running;
  } else running.holders.add(holder);
  const started = running;
  return () => {
    started.holders.delete(holder);
    if (started.holders.size > 0) return;
    started.stop();
    if (globals[pollerKey] === started) delete globals[pollerKey];
  };
}
