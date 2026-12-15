// The open chat is acknowledged while it shows: annotations/read-session.ts
// `startReadingSession`, which contexts/session-context.tsx starts for the routed session while the
// app is actively visible and its host connected (features/session's `OpenSessionRead`). A row's
// Mark as read is `HostStore.markRead` (`acknowledgeSessionRead`).
import { type Accessor, effect, signal, untracked } from "nsh";
import { ApiError, isConnectionEnded, isNotFound } from "../api";
import { pluginRpc } from "../ext/config";
import { sessionAnnotation } from "../model/status";
import type { SessionInfo } from "../types";
import type { HostStore } from "./host-store";

/** `matchRevision` clears only the annotation revision this read saw; a newer one is refused. */
async function clearManualUnread(
  host: HostStore,
  session: SessionInfo,
  { signal, matchRevision = false }: { signal?: AbortSignal; matchRevision?: boolean } = {},
) {
  const annotation = sessionAnnotation(session);
  if (!annotation?.unread) return;
  await pluginRpc(
    host.api,
    "annotations.apply",
    {
      sessionID: session.id,
      ops: [{ op: "unread.set", unread: false }],
      ...(matchRevision ? { expectedRev: annotation.rev } : {}),
    },
    { signal },
  );
}

/**
 * Views `session` up to its idle time when it completed since it was last viewed, after clearing a
 * manual unread mark unless `clearManual` is false. Resolves the watermark acknowledged.
 */
export async function acknowledgeSessionRead(
  host: HostStore,
  session: SessionInfo,
  { clearManual = true, signal }: { clearManual?: boolean; signal?: AbortSignal } = {},
): Promise<number | undefined> {
  if (signal?.aborted) return;
  if (clearManual) await clearManualUnread(host, session);
  if (signal?.aborted) return;
  const idle = session.time.idle ?? 0;
  if (idle > (session.time.viewed ?? 0)) await host.api.view(session.id, idle, signal);
  return Math.max(idle, session.time.viewed ?? 0);
}

/** The native root, which OpenCode's own clients acknowledge for every family member. */
async function readRoot(host: HostStore, sessionID: string, signal: AbortSignal) {
  let session = await host.api.getSession(sessionID, signal);
  const seen = new Set([session.id]);
  while (session.parentID && !seen.has(session.parentID)) {
    const parentID = session.parentID;
    seen.add(parentID);
    try {
      session = await host.api.getSession(parentID, signal);
    } catch (error) {
      // The tree promotes an orphan to a root; acknowledge that surviving branch too.
      if (!isNotFound(error)) throw error;
      break;
    }
  }
  return session;
}

/** The read ended with its connection or was cancelled (opencode/requests.ts `isReadTeardown`). */
function isReadTeardown(error: unknown): boolean {
  let cause = error;
  for (let depth = 0; depth < 8; depth++) {
    if (isConnectionEnded(cause) || (cause as { code?: unknown } | null)?.code === "cancelled") return true;
    if (!cause || typeof cause !== "object" || !("cause" in cause)) break;
    cause = cause.cause;
  }
  return false;
}

/**
 * One route entry, shared by its activations until navigation replaces it. `marker` is the manual
 * unread time the entry found and still has to clear: unset until an activation reads the root,
 * null once nothing is left to clear. `root` is the root that read found.
 */
export interface RouteEntry {
  marker?: number | null;
  clearing?: Promise<void>;
  root?: string;
}

/**
 * Clears the marker the entry found, once across overlapping activations, and never a marker
 * set after it: refocusing the window or reconnecting resumes the same entry.
 */
async function openEntry(host: HostStore, session: SessionInfo, entry: RouteEntry, signal: AbortSignal) {
  // An earlier activation's clear settles first, even when that activation was aborted.
  while (entry.clearing) await entry.clearing.catch(() => undefined);
  if (signal.aborted) return;
  const marked = sessionAnnotation(session)?.unread?.at ?? null;
  if (entry.marker === undefined) entry.marker = marked;
  if (marked === null || marked !== entry.marker) {
    entry.marker = null;
    return;
  }
  const clearing = (async () => {
    try {
      await clearManualUnread(host, session, { signal, matchRevision: true }).catch((error: unknown) => {
        // The record changed after this read, so the entry's marker was cleared or replaced.
        if (!(error instanceof ApiError && error.code === "stale_rev")) throw error;
      });
      entry.marker = null;
    } finally {
      entry.clearing = undefined;
    }
  })();
  entry.clearing = clearing;
  await clearing;
}

/**
 * Calls `listener` each time the record of the session `id()` names changes, not for the record it
 * has when it starts being followed. An effect, made at
 * once so that it stops with the owner it was made in; `stop` silences it before then.
 */
function onSessionInfo(host: HostStore, id: Accessor<string | undefined>, listener: () => void): () => void {
  let stopped = false;
  let followed = untracked(id);
  let last = followed === undefined ? undefined : untracked(() => host.session(followed!));
  effect(() => {
    const current = id();
    const info = current === undefined ? undefined : host.session(current);
    if (current !== followed) {
      followed = current;
      last = info;
      return;
    }
    if (info === last || stopped) return;
    last = info;
    untracked(listener);
  });
  return () => {
    stopped = true;
  };
}

/**
 * One visible route activation; later idle watermarks of the root are acknowledged serially. Call
 * it in an owner (an effect, as `OpenSessionRead` does): it follows the records with effects.
 * Returns its stop.
 */
export function startReadingSession(host: HostStore, sessionID: string, entry: RouteEntry): () => void {
  const controller = new AbortController();
  // The root is followed once the activation has read it (an effect can't be made after an await).
  const followedRoot = signal<string | undefined>(undefined);
  const stops = [onSessionInfo(host, () => sessionID, request), onSessionInfo(host, followedRoot, request)];
  let root: string | undefined;
  let activating = true;
  let running = false;
  let dirty = false;
  let viewed = 0;
  /**
   * A reconnect or a return to the app resumes an entry with nothing left to clear, and its root is
   * known. A settled root's replica copy is enough: the replay carries what moves it, and `drain`
   * acknowledges from it. A root last seen running may have finished meanwhile, which a read shows
   * before the replay's own read does.
   */
  async function activate(): Promise<string> {
    const known = entry.marker === null ? entry.root : undefined;
    const cached = known ? untracked(() => host.session(known)) : undefined;
    if (known && cached && (cached.time.busy ?? 0) <= (cached.time.idle ?? 0)) {
      dirty = true;
      return known;
    }
    // Read the activation's current annotation, even if the cached row predates navigation.
    const session = await readRoot(host, (cached && known) || sessionID, controller.signal);
    await openEntry(host, session, entry, controller.signal);
    viewed = (await acknowledgeSessionRead(host, session, { clearManual: false, signal: controller.signal })) ?? viewed;
    entry.root = session.id;
    return session.id;
  }
  async function drain() {
    if (running || controller.signal.aborted) return;
    running = true;
    // Consume only this attempt's request. A reset arriving while it awaits owns the next turn.
    try {
      if (activating) {
        dirty = false;
        root = await activate();
        activating = false;
        if (controller.signal.aborted) return;
        if (root !== sessionID) followedRoot.set(root);
      }
      while (dirty && !controller.signal.aborted) {
        dirty = false;
        const id = root;
        const session = id ? untracked(() => host.session(id)) : undefined;
        if (session && (session.time.idle ?? 0) > Math.max(viewed, session.time.viewed ?? 0)) {
          viewed = (await acknowledgeSessionRead(host, session, { clearManual: false, signal: controller.signal })) ?? viewed;
        }
      }
    } catch (error) {
      if (!controller.signal.aborted && !isReadTeardown(error)) console.warn("Could not acknowledge the visible session", error);
    } finally {
      running = false;
      if (dirty && !controller.signal.aborted) void drain();
    }
  }
  function request() {
    dirty = true;
    void drain();
  }
  // Re-evaluate the current watermark after recovery. These writes are revisioned/idempotent;
  // this is not a retry of an arbitrary action with a lost reply.
  stops.push(
    host.events.subscribe((frame) => {
      if (frame.type === "reset") request();
    }),
  );
  request();
  return () => {
    controller.abort();
    stops.forEach((stop) => stop());
  };
}