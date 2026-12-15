// A session's automatic Claude resumes. Native automations have no change event, so a session's
// resumes are read while observed and again on its execution and inbox events, its archive or
// deletion, config changes and reconnects. Cancel reads, deletes each resume, and reads again: a
// resume can appear between the observed list and the delete.
import { signal, untracked, type Accessor } from "nsh";
import { isOpenCodeAutomationsDisabled } from "@hoorse/protocol/opencode/index";
import { activePoolResumeRows, type PoolResumeRow } from "@hoorse/protocol/pool-resume";
import { ApiError } from "../api";
import { ExtResource, bindToHost, type ReadState } from "../ext/resource";
import type { OpenCodeEvent } from "../types";
import type { HostStore } from "./host-store";

export type { PoolResumeRow } from "@hoorse/protocol/pool-resume";

/** The daemon's refusal for a route missing from its table (packages/server/src/opencode/policy.ts). */
const UNKNOWN_ROUTE = "Native operation is not allowlisted";
const AUTOMATION_PATH = "/api/experimental/automation";

const EXECUTION_EVENTS = new Set([
  "session.execution.started",
  "session.execution.failed",
  "session.execution.succeeded",
  "session.execution.interrupted",
  "session.inbox.enqueued",
  "session.archived",
  "session.deleted",
]);
const HOST_EVENTS = new Set(["config.updated", "rpc.opencode-improved.config.changed", "server.connected"]);

/** A read's state: `idle` until retained, then an `ExtResource`'s. */
export type PoolResumeState = ReadState<readonly PoolResumeRow[]> | { phase: "idle" };

/** One session's resumes (`store.sessionPoolResume(sessionID)`). */
export interface PoolResumeRead {
  /** Tracked. `idle` until retained. */
  state: Accessor<PoolResumeState>;
  /** The resumes while the read is ready, else none (tracked; `usePoolResumeControls`'s `owned`). */
  rows: Accessor<readonly PoolResumeRow[]>;
  /** Reads now and on the invalidating events until released. */
  retain(): () => void;
  /** Reads again (when retained). */
  refresh(): Promise<void>;
}

/**
 * Invalidations of one tick make one read: `session.execution.succeeded` and `session.inbox.enqueued`
 * arrive together, and a burst must not read the automations twice (a read in flight still follows).
 */
class CoalescedResource<Value> extends ExtResource<Value> {
  private queued = false;

  override invalidate() {
    if (this.queued) return;
    this.queued = true;
    queueMicrotask(() => {
      this.queued = false;
      super.invalidate();
    });
  }
}

const IDLE: PoolResumeState = { phase: "idle" };
const NO_ROWS: readonly PoolResumeRow[] = [];

class PoolResumeEntry implements PoolResumeRead {
  /** The current retain cycle's read, made on the first retain and dropped on the last release. */
  private readonly resource = signal<CoalescedResource<readonly PoolResumeRow[]> | null>(null);
  private observers = 0;
  private end: (() => void) | null = null;

  constructor(
    readonly sessionID: string,
    private readonly host: HostStore,
    private readonly read: (sessionID: string, signal: AbortSignal) => Promise<readonly PoolResumeRow[]>,
  ) {}

  readonly state: Accessor<PoolResumeState> = () => this.resource()?.state() ?? IDLE;
  readonly rows: Accessor<readonly PoolResumeRow[]> = () => {
    const state = this.state();
    return state.phase === "ready" ? state.data : NO_ROWS;
  };

  retain(): () => void {
    if (this.observers++ === 0) {
      const resource = new CoalescedResource("pool resumes", (signal) => this.read(this.sessionID, signal));
      const binding = bindToHost(this.host, [resource], {
        events: (event: OpenCodeEvent) => {
          const data = event.data as { sessionID?: unknown } | undefined;
          return HOST_EVENTS.has(event.type) || (EXECUTION_EVENTS.has(event.type) && data?.sessionID === this.sessionID);
        },
      });
      const release = resource.retain();
      this.end = () => {
        release();
        binding.release();
        resource.dispose();
        this.resource.set(null);
      };
      this.resource.set(resource);
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      // The last observer gone: the read starts over next time.
      if (--this.observers === 0) this.dispose();
    };
  }

  refresh(): Promise<void> {
    return untracked(() => this.resource())?.refresh() ?? Promise.resolve();
  }

  dispose() {
    this.end?.();
    this.end = null;
    this.observers = 0;
  }
}

/** The pool-resume reads of one host (`createPoolResumeReads`). */
export class PoolResumeReads {
  private readonly entries = new Map<string, PoolResumeEntry>();
  private readonly cancellationRefreshes = new Set<string>();
  private cancellations = 0;
  private resumeRefreshPending = false;

  constructor(private readonly host: HostStore) {}

  /** A session's resumes, kept per session. */
  session(sessionID: string): PoolResumeRead {
    let entry = this.entries.get(sessionID);
    if (!entry) {
      entry = new PoolResumeEntry(sessionID, this.host, (id, signal) => this.readRows(id, signal));
      this.entries.set(sessionID, entry);
    }
    return entry;
  }

  /**
   * Cancels a session's automatic resumes: reads them, deletes each, reads again. Throws "Automatic
   * resume is still scheduled. Try again." when one remains. Resolves how many it deleted.
   */
  async cancel(sessionID: string, signal?: AbortSignal): Promise<number> {
    this.cancellations++;
    try {
      const abort = signal ?? new AbortController().signal;
      const owned = await this.readRows(sessionID, abort);
      for (const row of owned) await this.host.api.native("DELETE", `${AUTOMATION_PATH}/${encodeURIComponent(row.id)}`, { signal });
      // Deletion is not an atomic veto over an already-admitting native wake.
      const remaining = await this.readRows(sessionID, abort);
      if (remaining.length) throw new Error("Automatic resume is still scheduled. Try again.");
      return owned.length;
    } finally {
      this.cancellations--;
      this.cancellationRefreshes.add(sessionID);
      if (!this.cancellations) {
        if (this.resumeRefreshPending) {
          this.resumeRefreshPending = false;
          void this.refresh();
        } else {
          for (const id of this.cancellationRefreshes) void this.entries.get(id)?.refresh();
        }
        this.cancellationRefreshes.clear();
      }
    }
  }

  /** Reads every observed session again (skipped while a cancel runs). */
  async refresh(): Promise<void> {
    if (this.cancellations) return;
    await Promise.all([...this.entries.values()].map((entry) => entry.refresh()));
  }

  /** The app came back (`refreshOnResume`): after any running cancel. */
  refreshOnResume() {
    if (this.cancellations) {
      this.resumeRefreshPending = true;
      return;
    }
    void this.refresh();
  }

  dispose() {
    for (const entry of this.entries.values()) entry.dispose();
    this.entries.clear();
  }

  private async readRows(sessionID: string, signal: AbortSignal): Promise<PoolResumeRow[]> {
    try {
      const list = await this.host.api.native<unknown[] | { data: unknown[] }>("GET", AUTOMATION_PATH, { query: { sessionID }, signal });
      return activePoolResumeRows(Array.isArray(list) ? list : list?.data, sessionID);
    } catch (error) {
      if (isOpenCodeAutomationsDisabled(error) || (error instanceof ApiError && isOpenCodeAutomationsDisabled(error.data))) return [];
      // A daemon from before automations does not know the route; Stop must still interrupt there.
      if (error instanceof ApiError && error.code === "not_allowed" && error.message === UNKNOWN_ROUTE) return [];
      throw error;
    }
  }
}