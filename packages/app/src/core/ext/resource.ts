// A demand-owned read with a retained immutable value. It lives outside component owners: consumers `retain()`
// it (a component calls `retainWhileMounted`) and the value is a tracked signal.
//
//   phase  disconnected: the host is not connected (data kept for display)
//          loading:      a read runs (data kept)
//          ready:        data is current
//          error:        the last read failed (data kept)
import { cleanup, signal, type Accessor } from "nsh";
import { ApiError } from "../api";
import type { HostStore } from "../stores/host-store";
import type { EventFrame } from "../transport";
import type { OpenCodeEvent } from "../types";

export type ReadState<Value> =
  | { phase: "disconnected"; data: Value | undefined }
  // failure: the failure the value is kept through while the read runs again (a read that timed out), if any.
  | { phase: "loading"; data: Value | undefined; failure?: unknown }
  | { phase: "ready"; data: Value }
  | { phase: "error"; data: Value | undefined; error: unknown };

/** The failure a value is kept through: the last read's error, a read that timed out, or null (none, or a read answered). */
export function readFailure<Value>(state: ReadState<Value>): unknown {
  if (state.phase === "error") return state.error;
  return state.phase === "loading" && state.failure !== undefined ? state.failure : null;
}

/** A read that has answered: with data, or failed. A retained read holds until then. */
export function readAnswered(state: ReadState<unknown>): boolean {
  return state.data !== undefined || state.phase === "error";
}

export const RECOVERY_ATTEMPTS = 3;
export const RECOVERY_TIMEOUT_MS = 30_000;
export const RECOVERY_QUIET_MS = 1_000;

/** A read that kept overlapping newer changes, or ran out of time. */
export class RecoveryError extends Error {
  constructor(
    readonly resource: string,
    readonly attempts: number,
    readonly reason: "timeout" | "overlap",
  ) {
    super(reason === "timeout" ? `Reading ${resource} timed out.` : `${resource} kept changing while it was read.`);
    this.name = "RecoveryError";
  }
}

const PERMANENT_REFUSALS = new Set(["not_allowed", "access_denied", "version_mismatch", "bad_request", "folder_missing"]);

/** Worth retrying on its own: a dropped connection, a timeout, an unavailable plugin (503). */
export function isTransientReadError(error: unknown): boolean {
  if (error instanceof RecoveryError) return true;
  if (!(error instanceof ApiError)) {
    const code = (error as { code?: unknown } | null)?.code;
    return code === "not_connected" || code === "connection_lost" || code === "DAEMON_CONNECTION_LOST";
  }
  if (error.status === 503) return true;
  return error.status === 0 && !PERMANENT_REFUSALS.has(error.code ?? "");
}

/** Something consumers keep alive while they show it. */
export interface Retainable {
  retain(): () => void;
}

/** Keeps `target` retained while the calling component is mounted. Call it in a component body. */
export function retainWhileMounted<T extends Retainable>(target: T): T {
  cleanup(target.retain());
  return target;
}

/** What the device keeps of a resource's value, so an offline launch has it (`HostStore.keep`). */
export interface KeptValue<Value> {
  load(): Promise<Value | null>;
  save(value: Value): void;
  /** Calls `listener` when the device drops what it kept (another person is here); returns the stop. */
  dropped?(listener: () => void): () => void;
}

/** A resource's kept value under `name` in the host's kept store. */
export function hostKept<Value>(host: HostStore, name: string): KeptValue<Value> {
  return { load: () => host.kept<Value>(name), save: (value) => host.keep(name, value), dropped: (listener) => host.onCacheDropped(listener) };
}

export class ExtResource<Value> implements Retainable {
  private readonly stateSignal = signal<ReadState<Value>>({ phase: "disconnected", data: undefined });
  private consumers = 0;
  private connected = false;
  private disposed = false;
  private revision = 0;
  private dirty = true;
  private resumable = false;
  private pending: { abort: AbortController; promise: Promise<void> } | null = null;
  private quiet: ReturnType<typeof setTimeout> | undefined;
  private settlingError: RecoveryError | undefined;
  private retryDelay = RECOVERY_QUIET_MS;
  /** Whether the value on show is the device's own copy: no read has answered since. */
  private keptShown = false;

  /**
   * `kept`: the value this device kept the last time, shown until a read answers (`showKept`) and written when one
   * does. A value it holds is never taken for current.
   */
  constructor(
    readonly label: string,
    private readonly read: (signal: AbortSignal) => Promise<Value>,
    private readonly kept?: KeptValue<Value>,
  ) {
    if (kept) {
      void kept.load().then((value) => value !== null && this.showKept(value)).catch(() => {});
      kept.dropped?.(() => this.dropKept());
    }
  }

  /** The whole read state (tracked). */
  readonly state: Accessor<ReadState<Value>> = () => this.stateSignal();
  /** The latest value, kept while loading again, offline or after a failure (tracked). */
  readonly data: Accessor<Value | undefined> = () => this.stateSignal().data;
  readonly phase: Accessor<ReadState<Value>["phase"]> = () => this.stateSignal().phase;
  /** The last read's failure, or null (tracked). */
  readonly error: Accessor<unknown> = () => {
    const state = this.stateSignal();
    return state.phase === "error" ? state.error : null;
  };

  private publish(next: ReadState<Value>) {
    this.stateSignal.set(next);
  }

  private clearQuiet() {
    clearTimeout(this.quiet);
    this.quiet = undefined;
  }

  private start(): Promise<void> {
    if (!this.connected || this.disposed || this.consumers === 0 || !this.dirty) return Promise.resolve();
    if (this.pending) return this.pending.promise;
    this.clearQuiet();
    this.settlingError = undefined;
    const abort = new AbortController();
    const run = { abort, promise: Promise.resolve() };
    this.pending = run;
    const before = this.stateSignal();
    this.publish({ phase: "loading", data: before.data, failure: readFailure(before) });
    run.promise = this.recover(run).finally(() => {
      if (this.pending === run) this.pending = null;
    });
    return run.promise;
  }

  private async recover(run: { abort: AbortController; promise: Promise<void> }) {
    let attempts = 0;
    const timer = setTimeout(() => run.abort.abort(new RecoveryError(this.label, attempts, "timeout")), RECOVERY_TIMEOUT_MS);
    const cancelled = new Promise<never>((_resolve, reject) => {
      run.abort.signal.addEventListener("abort", () => reject(run.abort.signal.reason), { once: true });
    });
    cancelled.catch(() => {});
    try {
      while (attempts < RECOVERY_ATTEMPTS) {
        const started = this.revision;
        attempts++;
        let value: Value;
        try {
          value = await Promise.race([this.read(run.abort.signal), cancelled]);
        } catch (error) {
          // What the read was reading changed while it ran (a rewind's commit under its stage's todo scan): read again.
          if (!run.abort.signal.aborted && this.pending === run && started !== this.revision) continue;
          throw error;
        }
        if (run.abort.signal.aborted || this.pending !== run) return;
        if (started !== this.revision) continue;
        this.dirty = false;
        this.retryDelay = RECOVERY_QUIET_MS;
        const previous = this.stateSignal().data;
        const same = previous !== undefined && JSON.stringify(value) === JSON.stringify(previous);
        this.keptShown = false;
        this.publish({ phase: "ready", data: same ? (previous as Value) : value });
        // A value that came from the device's own copy is kept again by its first answer, not by every one.
        if (!same) this.kept?.save(value);
        return;
      }
      throw new RecoveryError(this.label, attempts, "overlap");
    } catch (error) {
      if (!this.disposed && this.connected && this.pending === run) {
        this.settlingError = error instanceof RecoveryError ? error : undefined;
        const before = this.stateSignal();
        // A read that timed out is a failure the value is kept through until a read answers; an overlap is not one.
        const failure = this.settlingError?.reason === "timeout" ? this.settlingError : readFailure(before);
        this.publish(
          this.settlingError && (before.data !== undefined || this.settlingError.reason === "overlap")
            ? { phase: "loading", data: before.data, failure }
            : { phase: "error", data: before.data, error },
        );
        if (error instanceof RecoveryError && error.reason === "overlap") this.waitForQuiet();
        else if (isTransientReadError(error)) {
          this.waitForQuiet(this.retryDelay);
          this.retryDelay = Math.min(this.retryDelay * 2, 30_000);
        }
      }
    } finally {
      clearTimeout(timer);
      run.abort.abort();
    }
  }

  private waitForQuiet(delay = RECOVERY_QUIET_MS) {
    this.clearQuiet();
    this.quiet = setTimeout(() => {
      this.quiet = undefined;
      void this.start();
    }, delay * (0.75 + Math.random() * 0.5));
  }

  /** Keeps the value live (reads while connected); returns the release. */
  retain(): () => void {
    this.consumers++;
    void this.start();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.consumers--;
      if (this.consumers === 0) {
        this.clearQuiet();
        this.pending?.abort.abort();
        this.pending = null;
      }
    };
  }

  /** A value already known (a cache): shown until the first read replaces it. */
  seed(value: Value) {
    if (this.disposed || this.pending || this.stateSignal().data !== undefined) return;
    this.dirty = false;
    this.resumable = !this.connected;
    this.publish({ phase: "ready", data: value });
  }

  /**
   * The value the device kept: shown while the host is away or a read runs, and replaced by the first answer. It
   * does not count as current: the resource still reads when the host is there.
   */
  showKept(value: Value) {
    const state = this.stateSignal();
    if (this.disposed || state.data !== undefined) return;
    this.keptShown = true;
    this.publish({ ...state, data: value } as ReadState<Value>);
  }

  /** Takes the kept value off the screen when no read has answered since (the cache was another person's). */
  private dropKept() {
    const state = this.stateSignal();
    if (!this.keptShown || state.phase === "ready") return;
    this.keptShown = false;
    this.publish({ ...state, data: undefined } as ReadState<Value>);
  }

  /** A resumed stream replays what was missed: keep a current value instead of reading again. */
  resume() {
    if (this.disposed || this.connected) return;
    const data = this.stateSignal().data;
    if (this.resumable && !this.dirty && data !== undefined) {
      this.connected = true;
      this.resumable = false;
      this.publish({ phase: "ready", data });
      return;
    }
    this.setConnected(true);
  }

  /**
   * Reads now and resolves with a fresh value (rejects with the failure). The resource must be
   * connected (bound to its host): use the owning store's `load()`/`retain()` for a host read.
   */
  async load(): Promise<Value> {
    const release = this.retain();
    try {
      await this.start();
      return await this.settledValue();
    } finally {
      release();
    }
  }

  /**
   * Reads again even when a value is current (the logs page's Refresh: invalidateQueries in the
   * source) and resolves with the fresh value, rejecting with the failure: a host whose read
   * starts failing is marked stale instead of staying silently clearable.
   */
  async reload(): Promise<Value> {
    const release = this.retain();
    try {
      this.revision++;
      this.dirty = true;
      await this.start();
      return await this.settledValue();
    } finally {
      release();
    }
  }

  private async settledValue(): Promise<Value> {
    for (;;) {
      const replacement = this.pending;
      if (!replacement || this.stateSignal().phase !== "loading") break;
      await replacement.promise;
    }
    const state = this.stateSignal();
    if (state.phase === "ready") return state.data;
    if (state.phase === "error") throw state.error;
    if (this.connected && this.settlingError) throw this.settlingError;
    throw Object.assign(new Error("Host is disconnected"), { code: "connection_lost" });
  }

  /** Reads again (a retry, a pull to refresh); resolves when that read settles. */
  refresh(): Promise<void> {
    this.revision++;
    this.dirty = true;
    return this.start();
  }

  /** Applies a known change to the loaded value; a read in flight runs again. */
  patch(change: (value: Value) => Value) {
    if (this.disposed) return;
    this.revision++;
    const state = this.stateSignal();
    if (state.data === undefined) return;
    this.publish({ ...state, data: change(state.data) } as ReadState<Value>);
  }

  /** The value is stale (an event said so): read again when consumers want it. */
  invalidate() {
    this.revision++;
    this.dirty = true;
    if (this.quiet !== undefined) this.waitForQuiet();
    else void this.start();
  }

  setConnected(next: boolean, waiting = false) {
    if (this.disposed) return;
    const state = this.stateSignal();
    if (this.connected === next) {
      if (!next && state.phase !== (waiting ? "loading" : "disconnected"))
        this.publish({ phase: waiting ? "loading" : "disconnected", data: state.data });
      return;
    }
    this.resumable = !next && !this.dirty && !this.pending && state.phase === "ready";
    this.connected = next;
    this.retryDelay = RECOVERY_QUIET_MS;
    this.dirty = !this.resumable;
    this.revision++;
    if (this.connected) void this.start();
    else {
      this.clearQuiet();
      this.pending?.abort.abort();
      this.pending = null;
      this.publish({ phase: waiting ? "loading" : "disconnected", data: state.data });
    }
  }

  dispose() {
    this.disposed = true;
    this.clearQuiet();
    this.pending?.abort.abort();
    this.pending = null;
    this.consumers = 0;
  }
}

export interface HostBindingOptions {
  /** Events that make the value stale. */
  events?: ReadonlySet<string> | ((event: OpenCodeEvent) => boolean);
  /** Folders whose event tier the value needs (leased while bound). */
  folders?: () => readonly (string | null | undefined)[];
  /** The session whose event tier the value needs (leased while bound). */
  session?: string;
  /** Hears every event while bound: for one that changes the value without a read. */
  onEvent?: (event: OpenCodeEvent) => void;
  /**
   * Reconnect on the event stream's answer alone: after a
   * drop the stream says `resumed` (the value is kept) or `reset` (it is read again), so the host
   * coming back online reads nothing by itself.
   */
  followStream?: boolean;
}

export interface HostBinding {
  /** Leases one more folder's event tier (deduplicated) for the binding's lifetime. */
  leaseFolder(directory: string | null | undefined): void;
  release(): void;
}

/**
 * Follows the host for `resources` (the app's `followConnection` plus its invalidation
 * listener): connected while the link is online, `reset` reads again, `resumed` keeps the
 * value, matching events invalidate.
 */
export function bindToHost(host: HostStore, resources: readonly ExtResource<any>[], options: HostBindingOptions = {}): HostBinding {
  const leases = new Map<string, () => void>();
  const matches = (event: OpenCodeEvent) => {
    const filter = options.events;
    if (!filter) return false;
    return typeof filter === "function" ? filter(event) : filter.has(event.type);
  };
  const leaseFolder = (directory: string | null | undefined) => {
    if (!directory || leases.has(directory)) return;
    leases.set(directory, host.events.leaseFolder(directory));
  };
  const releaseSession = options.session ? host.events.leaseSession(options.session) : undefined;
  for (const folder of options.folders?.() ?? []) leaseFolder(folder);
  const each = (fn: (resource: ExtResource<any>) => void) => resources.forEach(fn);
  each((resource) => resource.setConnected(host.connected()));
  // With `followStream`, a reset that came before the host read online reads once it does.
  let resetOffline = false;
  const stopStatus = host.link.onStatus((status) => {
    if (status === "online") {
      if (options.followStream && !resetOffline) return;
      resetOffline = false;
      each((resource) => resource.setConnected(true));
    } else if (status === "offline" || status === "error" || status === "idle") each((resource) => resource.setConnected(false));
  });
  const stopFrames = host.events.subscribe((frame: EventFrame) => {
    if (frame.type === "event") {
      if (matches(frame.event)) each((resource) => resource.invalidate());
      options.onEvent?.(frame.event);
    } else if (frame.type === "resumed") {
      each((resource) => resource.resume());
    } else if (frame.type === "reset") {
      resetOffline = !host.connected();
      each((resource) => {
        resource.setConnected(false, true);
        if (host.connected()) resource.setConnected(true);
      });
    } else each((resource) => resource.setConnected(false));
  });
  let released = false;
  return {
    leaseFolder,
    release() {
      if (released) return;
      released = true;
      stopStatus();
      stopFrames();
      releaseSession?.();
      for (const release of leases.values()) release();
      leases.clear();
      each((resource) => resource.setConnected(false));
    },
  };
}

/**
 * One shared, reference-counted host binding for a set of resources: the first `retain` binds
 * and retains them all, the last release unbinds.
 */
export class HostResources implements Retainable {
  private consumers = 0;
  private binding: HostBinding | null = null;
  private releases: (() => void)[] = [];

  constructor(
    readonly host: HostStore,
    private readonly resources: readonly ExtResource<any>[],
    private readonly options: HostBindingOptions = {},
  ) {}

  retain(): () => void {
    if (++this.consumers === 1) {
      this.binding = bindToHost(this.host, this.resources, this.options);
      this.releases = this.resources.map((resource) => resource.retain());
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (--this.consumers === 0) this.unbind();
    };
  }

  private unbind() {
    for (const release of this.releases.splice(0)) release();
    this.binding?.release();
    this.binding = null;
  }

  /** Unbinds whoever still retains, for good. */
  dispose() {
    this.unbind();
    for (const resource of this.resources) resource.dispose();
  }

  /** Leases a folder while bound (no-op while nothing retains). */
  leaseFolder(directory: string | null | undefined) {
    this.binding?.leaseFolder(directory);
  }
}

/** A per-host cache of one shared instance (the app's WeakMap sources). */
export function perHost<T>(create: (host: HostStore) => T): (host: HostStore) => T {
  const cache = new WeakMap<HostStore, T>();
  return (host) => {
    let value = cache.get(host);
    if (value === undefined) {
      value = create(host);
      cache.set(host, value);
    }
    return value;
  };
}
