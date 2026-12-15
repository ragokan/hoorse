// One resumable event subscription per host, fanned out to every listener. Demand is the union
// of leases (open sessions, watched folders) on top of host-wide discovery, trimmed to the
// daemon's limits (8 folders, 32 sessions; most recent leases win). A changed union only
// `update()`s the one resumable listener, which keeps state (docs/client-api.md §5.3).
//
// `lease(demand)` is the app's demand lease: it is
// validated and admitted within the limits, or its `state()` reads the error; a daemon refusal of
// the union (`bad_request`, e.g. a missing folder) rolls back the newest folder contribution not yet
// accepted; a deleted session leaves the union. `leaseSession` / `leaseFolder` keep their own rule:
// never refused, the oldest trimmed over the limits.
import { signal, type Accessor, type Signal } from "nsh";
import type { EventDemand, EventFrame, EventsHandle, EventsTunnelState, HostTransport } from "./transport";

export const DEMAND_LIMITS = { folders: 8, sessions: 32 } as const;

/** Deleted sessions the hub remembers (oldest first out): a deleted id never returns, so this only bounds the set. */
export const REMOVED_SESSIONS_KEPT = 2048;

export type EventListener = (frame: EventFrame) => void;

/** What a demand lease asks the host's event stream to cover (leases.ts `LeaseDemand`). */
export interface LeaseDemand {
  folders?: readonly string[];
  sessions?: readonly string[];
}

/** A lease the host can't serve: `bad_request` for an invalid or oversized demand, or the daemon's code. */
export class DemandLeaseError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "DemandLeaseError";
  }
}

/** A lease's state (leases.ts `LeaseState`). */
export type LeaseState = { phase: "active" | "released" } | { phase: "error"; error: DemandLeaseError };

/** Call it to release; `state()` is tracked; `update` changes what it asks for. */
export type DemandLease = (() => void) & {
  state: Accessor<LeaseState>;
  update(next: LeaseDemand): void;
};

interface LeaseEntry {
  desired: LeaseDemand;
  selected: LeaseDemand | null;
  order: number;
  refused: boolean;
  /** The state, read without tracking; `signal` publishes it. */
  current: LeaseState;
  signal: Signal<LeaseState>;
}

function publish(entry: LeaseEntry, state: LeaseState) {
  if (state.phase !== "error" && entry.current.phase === state.phase) return;
  entry.current = state;
  entry.signal.set(state);
}

interface LeaseUnion {
  folders: string[];
  sessions: string[];
}

/** The union of lease selections, validated (leases.ts `union`, without the limits). */
function leaseUnion(selections: Iterable<LeaseDemand>, removed: ReadonlySet<string>): LeaseUnion {
  const folders = new Set<string>();
  const sessions = new Set<string>();
  for (const selection of selections) {
    for (const folder of selection.folders ?? []) {
      const path = folder.replace(/\/+$/, "") || "/";
      if (
        !folder ||
        folder.length > 8192 ||
        !path.startsWith("/") ||
        path.includes("\0") ||
        (path !== "/" &&
          path
            .slice(1)
            .split("/")
            .some((part) => !part || part === "." || part === ".."))
      )
        throw new DemandLeaseError("bad_request", "Select an absolute, normalized folder path");
      folders.add(path);
    }
    for (const id of selection.sessions ?? []) {
      if (!id || id.length > 256 || id === "global")
        throw new DemandLeaseError("bad_request", "Select a session ID, or a folder for global forms");
      if (!removed.has(id)) sessions.add(id);
    }
  }
  return { folders: [...folders].sort(), sessions: [...sessions].sort() };
}

export class EventHub {
  private readonly listeners = new Set<EventListener>();
  private readonly sessionLeases = new Map<string, number>();
  private readonly folderLeases = new Map<string, number>();
  private handle: EventsHandle | null = null;
  private lastDemand = "";
  // Demand leases (`lease`): entries by key, what went out with the last update and what the
  // daemon last accepted (for a refusal's rollback), and deleted sessions.
  private readonly leaseEntries = new Map<symbol, LeaseEntry>();
  private readonly removedSessions = new Set<string>();
  private leaseSequence = 0;
  private appliedEntries = new Map<symbol, LeaseDemand>();
  private acceptedEntries = new Map<symbol, LeaseDemand>();
  private readonly rollbacks: Set<symbol>[] = [];
  private refusedDemand = "";
  private stopState: (() => void) | null = null;

  constructor(private readonly transport: () => HostTransport) {}

  /** Opens the subscription (idempotent). */
  start(): void {
    if (this.handle) return;
    const demand = this.demand();
    this.lastDemand = JSON.stringify(demand);
    this.appliedEntries = this.selections();
    this.handle = this.transport().events(demand, (frame) => {
      this.observe(frame);
      for (const listener of [...this.listeners]) {
        try {
          listener(frame);
        } catch (error) {
          console.error("[core] event listener failed", error);
        }
      }
    });
    const transport = this.transport();
    this.stopState = transport.onEventsState?.((state) => this.onEventsState(state)) ?? null;
  }

  stop(): void {
    this.handle?.release();
    this.handle = null;
    this.lastDemand = "";
    this.stopState?.();
    this.stopState = null;
  }

  /** Adds a listener for every frame; returns its removal. */
  subscribe(listener: EventListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Asks for a session's full event tier (deltas, tools, permissions); returns the release. */
  leaseSession(sessionID: string): () => void {
    return this.countLease(this.sessionLeases, sessionID);
  }

  /** Asks for a folder's catalog tier (agent/model/vcs invalidations); returns the release. */
  leaseFolder(directory: string): () => void {
    return this.countLease(this.folderLeases, directory);
  }

  /**
   * A demand lease (leases.ts `lease`; the app's `useHostDemandLease`): asks for `folders` and
   * `sessions` until released. `state()` (tracked) is `active`, `released`, or `error` with a
   * `DemandLeaseError`: an invalid folder or session id, the union over `DEMAND_LIMITS` (it is
   * admitted once others release), or the daemon's refusal of its folders (`bad_request`). An
   * `update` that fails keeps the previous selection. A deleted session leaves the union.
   */
  lease(next: LeaseDemand): DemandLease {
    const key = Symbol("lease");
    const entry = this.updateLease(key, next);
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      this.leaseEntries.delete(key);
      this.reconsider();
      publish(entry, { phase: "released" });
    };
    return Object.assign(release, {
      state: () => entry.signal(),
      update: (selection: LeaseDemand) => {
        if (!released) this.updateLease(key, selection);
      },
    });
  }

  /** Whether a session left the demand because it was deleted (leases.ts `isRemoved`). */
  isSessionRemoved(sessionID: string): boolean {
    return this.removedSessions.has(sessionID);
  }

  demand(): EventDemand {
    let leased: LeaseUnion = { folders: [], sessions: [] };
    try {
      leased = leaseUnion(this.selections().values(), this.removedSessions);
    } catch {
      // Admitted selections are valid; nothing to add otherwise.
    }
    return {
      discovery: true,
      folders: [...new Set([...this.folderLeases.keys(), ...leased.folders])].slice(-DEMAND_LIMITS.folders),
      sessions: [...new Set([...this.sessionLeases.keys(), ...leased.sessions])].slice(-DEMAND_LIMITS.sessions),
    };
  }

  private selections(): Map<symbol, LeaseDemand> {
    return new Map(
      [...this.leaseEntries].flatMap(([key, entry]) => (entry.selected ? [[key, entry.selected] as const] : [])),
    );
  }

  /** The leases' union with the other leases' keys, refused over the daemon's limits. */
  private admissible(selections: Iterable<LeaseDemand>) {
    const union = leaseUnion(selections, this.removedSessions);
    const folders = new Set([...this.folderLeases.keys(), ...union.folders]);
    const sessions = new Set([...this.sessionLeases.keys(), ...union.sessions]);
    if (folders.size > DEMAND_LIMITS.folders || sessions.size > DEMAND_LIMITS.sessions)
      throw new DemandLeaseError(
        "bad_request",
        `Select at most ${DEMAND_LIMITS.folders} folders and ${DEMAND_LIMITS.sessions} sessions per host`,
      );
  }

  private admit(key: symbol, entry: LeaseEntry) {
    const proposed = this.selections();
    proposed.set(key, entry.desired);
    try {
      this.admissible(proposed.values());
      entry.selected = entry.desired;
      publish(entry, { phase: "active" });
    } catch (error) {
      if (!(error instanceof DemandLeaseError)) throw error;
      publish(entry, { phase: "error", error });
    }
  }

  private reconsider() {
    for (const [key, entry] of this.leaseEntries) if (entry.current.phase === "error" && !entry.refused) this.admit(key, entry);
    this.sync();
  }

  private updateLease(key: symbol, next: LeaseDemand): LeaseEntry {
    let entry = this.leaseEntries.get(key);
    if (!entry) {
      const initial: LeaseState = { phase: "active" };
      entry = { desired: {}, selected: null, order: 0, refused: false, current: initial, signal: signal<LeaseState>(initial) };
      this.leaseEntries.set(key, entry);
    }
    entry.order = ++this.leaseSequence;
    entry.desired = { folders: [...(next.folders ?? [])], sessions: [...(next.sessions ?? [])] };
    entry.refused = false;
    this.admit(key, entry);
    this.reconsider();
    return entry;
  }

  private observe(frame: EventFrame) {
    if (frame.type === "event") {
      if (frame.event.type !== "session.deleted") return;
      const data = (frame.event.data ?? {}) as { sessionID?: unknown; info?: { id?: unknown } };
      const id = typeof data.sessionID === "string" ? data.sessionID : data.info?.id;
      if (typeof id === "string" && !this.removedSessions.has(id)) {
        this.removedSessions.add(id);
        while (this.removedSessions.size > REMOVED_SESSIONS_KEPT)
          this.removedSessions.delete(this.removedSessions.values().next().value!);
        this.reconsider();
      }
      return;
    }
    // A reset or resume while the stream is live: the daemon took what was sent.
    if (frame.type === "reset" || frame.type === "resumed") {
      const transport = this.transport();
      const state = transport.eventsState ? transport.eventsState() : null;
      if (!transport.eventsState || state?.events.status === "live") this.accepted();
    }
  }

  /** leases.ts `accepted`: records what the daemon took; retries earlier refusals but the last. */
  private accepted() {
    this.acceptedEntries = new Map(this.appliedEntries);
    this.refusedDemand = "";
    const previous = this.rollbacks.splice(0);
    // An opaque refusal can remove a healthy folder before the culprit: probe earlier removals again.
    if (previous.length > 1) {
      for (const key of new Set(previous.slice(0, -1).flatMap((keys) => [...keys]))) {
        const entry = this.leaseEntries.get(key);
        if (!entry?.refused) continue;
        entry.refused = false;
        this.admit(key, entry);
      }
      this.reconsider();
    }
  }

  private onEventsState(state: EventsTunnelState | null) {
    const events = state?.events;
    if (events?.status !== "failed") return;
    // The tunnel holds a refused union: handle each refusal once.
    if (this.refusedDemand === this.lastDemand) return;
    this.refusedDemand = this.lastDemand;
    this.reject(new DemandLeaseError(events.error.code, events.error.message));
  }

  /**
   * leases.ts `reject`: the daemon refuses a whole union for a missing folder. Rolls back the newest
   * folder contribution not yet accepted (to its accepted selection), until the union changes.
   */
  private reject(error: DemandLeaseError): boolean {
    if (error.code !== "bad_request") return false;
    const union = (selections: Iterable<LeaseDemand>) => {
      try {
        return leaseUnion(selections, this.removedSessions);
      } catch {
        return { folders: [], sessions: [] };
      }
    };
    const acceptedFolders = new Set(union(this.acceptedEntries.values()).folders);
    const refusedUnion = JSON.stringify(union(this.selections().values()));
    let changed = false;
    const removed = new Set<symbol>();
    for (;;) {
      const candidates = [...this.leaseEntries]
        .filter(([key, entry]) => this.appliedEntries.has(key) && (entry.selected?.folders?.length ?? 0) > 0)
        .sort((a, b) => b[1].order - a[1].order);
      const newest = candidates.find(([, entry]) => union([entry.selected ?? {}]).folders.some((folder) => !acceptedFolders.has(folder)));
      const candidate = newest ?? candidates[0];
      if (!candidate) break;
      const [key, entry] = candidate;
      entry.refused = true;
      removed.add(key);
      entry.selected = newest ? (this.acceptedEntries.get(key) ?? null) : null;
      publish(entry, { phase: "error", error });
      changed = true;
      if (JSON.stringify(union(this.selections().values())) !== refusedUnion) break;
    }
    if (changed) {
      this.rollbacks.push(removed);
      this.reconsider();
    }
    return changed;
  }

  private countLease(leases: Map<string, number>, key: string): () => void {
    const count = leases.get(key) ?? 0;
    // Re-insert so the newest lease sorts last (kept when over the limit).
    leases.delete(key);
    leases.set(key, count + 1);
    this.sync();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const left = (leases.get(key) ?? 1) - 1;
      if (left <= 0) leases.delete(key);
      else leases.set(key, left);
      // A refused demand lease may fit now.
      this.reconsider();
    };
  }

  private sync() {
    if (!this.handle) return;
    const demand = this.demand();
    const key = JSON.stringify(demand);
    if (key === this.lastDemand) return;
    this.lastDemand = key;
    this.appliedEntries = this.selections();
    this.handle.update(demand);
  }
}