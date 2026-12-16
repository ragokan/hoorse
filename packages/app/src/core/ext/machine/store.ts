// The Machine screen: a Mac's process snapshot every 3 s while shown, read through the first of its routes
// that answers (`machine.snapshot` for a host's own Mac, `machine.remote.snapshot` for one a host reads over
// SSH), the app icons it names (`machine.icon`, cached across views), and the Macs each host lists
// (`machine.list`).
import { signal, untracked, type Accessor, type Signal } from "nsh";
import type { MachineEntry, MachineSnapshot, MachineSort } from "@hoorse/protocol/machine";
import type { ExtDaemon } from "../daemon";
import { MachineIconCache } from "./icon-cache";
import type { MachineRoute } from "./machines";

/** How often a caller's poll reads. */
export const SNAPSHOT_INTERVAL_MS = 3000;

/**
 * How long one route's read may take before it counts as failed. A host reading a Mac over SSH answers
 * within about 15 s even when that Mac doesn't (connect 5 s, then its own 10 s limit); the client's own
 * limit is a minute, which left the first read's spinner up that long.
 */
export const SNAPSHOT_READ_TIMEOUT_MS = 20_000;

function withinMs<T>(read: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("The machine read took too long")), ms);
  });
  return Promise.race([read, late]).finally(() => clearTimeout(timer));
}

export type MachineReading =
  | { kind: "loading" | "unsupported" }
  | { kind: "live"; snapshot: MachineSnapshot; route: MachineRoute }
  | { kind: "offline"; reasons: { route: MachineRoute; reason: string }[] }
  | { kind: "error"; snapshot: MachineSnapshot | null; route: MachineRoute };

/** Shared by every Machine view, as in the app. */
export const machineIconCache = new MachineIconCache();

export function visibleIconKeys(groups: MachineSnapshot["groups"]): string {
  return groups
    .flatMap(({ iconKey }) => (iconKey ? [iconKey] : []))
    .sort()
    .join(",");
}

/** A host's daemon requests by the host's id (`extDaemon(core.host(id))`), or null for a host that isn't saved. */
export type MachineDaemons = (serverId: string) => ExtDaemon | null;

async function readRoute(daemon: ExtDaemon, route: MachineRoute, sort: MachineSort) {
  if (route.remote === null) {
    const result = await daemon.getMachineSnapshot(sort);
    if (result.snapshot === null) return { kind: "unsupported" } as const;
    return { kind: "live", snapshot: result.snapshot, route } as const;
  }
  const { snapshot, reason } = await daemon.getRemoteMachineSnapshot(route.remote, sort);
  if (snapshot) return { kind: "live", snapshot, route } as const;
  return { kind: "offline", reason: reason ?? route.remote + " sent no snapshot" } as const;
}

/**
 * A caller's polling (`start({ poll })`): calls `read` every `intervalMs` (3 s) while it wants the
 * snapshot live, e.g. src/app's `pollWhileAppDataActive(read, intervalMs, { actively: true })`.
 * Return a stop, or tie it to an owner that ends it (the view). `read` resolves whether to go on.
 */
export type MachinePoll = (read: () => Promise<boolean>, intervalMs: number) => void | (() => void);

/**
 * One Mac's Machine view state (`MachineChoice`: its key and routes). Reads while `start({ poll })`ed (a mounted,
 * visible screen), as the caller's `poll` calls `tick()`.
 * Each read goes to the first route that answers, starting with the one that answered last; the Mac is
 * offline only when every connected route says why.
 */
export class MachineMonitor {
  private readonly readingSignal = signal<MachineReading>({ kind: "loading" });
  private readonly sortSignal = signal<MachineSort>("memory");
  private readonly routesSignal: Signal<readonly MachineRoute[]>;
  private readonly iconsSignal = signal<{ keys: string; icons: ReadonlyMap<string, string> }>({ keys: "", icons: new Map() });
  private consumers = 0;
  private iconRun = 0;
  /** The index of the route that answered last, tried first. */
  private preferred = 0;
  /** Caller-driven reads: the latest read's number, the read in flight, and whether a read ended polling. */
  private tickSeq = 0;
  private ticking: { seq: number; sort: MachineSort; promise: Promise<boolean> } | null = null;
  private halted = false;

  constructor(
    /** The Mac's key (`MachineChoice.key`): its polling's key. */
    readonly key: string,
    routes: readonly MachineRoute[],
    private readonly daemons: MachineDaemons,
    /** Whether the view is visible (the app's focus and app-visibility); default always. */
    private readonly visible: () => boolean = () => true,
    private readonly readTimeoutMs = SNAPSHOT_READ_TIMEOUT_MS,
  ) {
    this.routesSignal = signal<readonly MachineRoute[]>(routes);
  }

  readonly reading: Accessor<MachineReading> = () => this.readingSignal();
  readonly sort: Accessor<MachineSort> = () => this.sortSignal();
  readonly routes: Accessor<readonly MachineRoute[]> = () => this.routesSignal();
  /** The icons (`iconKey` → PNG data) of the current snapshot's groups, as they load (tracked). */
  readonly icons: Accessor<ReadonlyMap<string, string>> = () => {
    const reading = this.readingSignal();
    const groups = "snapshot" in reading && reading.snapshot ? reading.snapshot.groups : [];
    const view = this.iconsSignal();
    return view.keys === visibleIconKeys(groups) ? view.icons : new Map();
  };

  /** The route's daemon while its host is connected. */
  private connected(serverId: string): ExtDaemon | null {
    const daemon = this.daemons(serverId);
    return daemon?.connected() ? daemon : null;
  }

  private active() {
    return this.consumers > 0 && this.visible() && untracked(this.routesSignal).some((route) => this.connected(route.serverId));
  }

  /**
   * One read with `sort` through the routes; `current()` false drops its answer. Resolves whether to poll on:
   * false for a host without machine support (not a Mac).
   */
  private async readSnapshot(sort: MachineSort, current: () => boolean): Promise<boolean> {
    const routes = untracked(this.routesSignal);
    const reasons: { route: MachineRoute; reason: string }[] = [];
    let unsupported = false;
    for (let offset = 0; offset < routes.length; offset++) {
      const index = (this.preferred + offset) % routes.length;
      const route = routes[index]!;
      const daemon = this.connected(route.serverId);
      if (!daemon) continue;
      const result = await withinMs(readRoute(daemon, route, sort), this.readTimeoutMs).catch(() => null);
      if (!current()) return false;
      if (!result) {
        const reading = this.readingSignal();
        this.readingSignal.set({ kind: "error", snapshot: "snapshot" in reading ? reading.snapshot : null, route });
        return true;
      }
      if (result.kind === "live") {
        this.preferred = index;
        this.readingSignal.set(result);
        void this.loadIcons(result.snapshot.groups, route.serverId);
        return true;
      }
      if (result.kind === "offline") reasons.push({ route, reason: result.reason });
      else unsupported = true;
    }
    if (reasons.length) this.readingSignal.set({ kind: "offline", reasons });
    // A host that is not a Mac won't change its answer.
    else if (unsupported) this.readingSignal.set({ kind: "unsupported" });
    return reasons.length > 0;
  }

  /**
   * Starts reading (a mounted Machine view); returns the stop. The caller drives it: `poll(read, intervalMs)`
   * is called once here with `read` = `tick()`, and its returned stop runs with this one.
   */
  start(options: { poll: MachinePoll }): () => void {
    if (++this.consumers === 1) this.halted = false;
    const stopDriven = options.poll(() => this.tick(), SNAPSHOT_INTERVAL_MS);
    let stopped = false;
    return () => {
      if (stopped) return;
      stopped = true;
      if (typeof stopDriven === "function") stopDriven();
      if (--this.consumers > 0) return;
      this.tickSeq++;
      this.ticking = null;
      this.iconRun++;
    };
  }

  /**
   * Reads the snapshot once now with the current sort (a caller's poll; `start({ poll })`). Joins a
   * read in flight for the same sort. Reads only while started, visible and a route's host is connected
   * (else resolves whether it is started), and not after a read ended polling (no machine
   * support) until `resume()`, `setSort()`, `setRoutes()` or the next first `start()`. Resolves whether to
   * poll on.
   */
  tick(): Promise<boolean> {
    if (this.consumers === 0 || this.halted) return Promise.resolve(false);
    if (!this.active()) return Promise.resolve(true);
    const sort = untracked(() => this.sortSignal());
    const running = this.ticking;
    if (running && running.seq === this.tickSeq && running.sort === sort) return running.promise;
    const seq = ++this.tickSeq;
    const promise = this.readSnapshot(sort, () => seq === this.tickSeq).then((again) => {
      if (seq !== this.tickSeq) return this.consumers > 0 && !this.halted;
      if (!again) this.halted = true;
      return again;
    });
    const entry = { seq, sort, promise };
    this.ticking = entry;
    void promise.finally(() => {
      if (this.ticking === entry) this.ticking = null;
    });
    return promise;
  }

  /** Polls again now (focus regained, reconnected). */
  resume() {
    if (this.consumers === 0) return;
    this.halted = false;
    void this.tick();
  }

  /** Reads again at once with the current sort, dropping the read in flight. */
  private restart() {
    if (this.consumers === 0) return;
    this.halted = false;
    this.tickSeq++;
    void this.tick();
  }

  setSort(sort: MachineSort) {
    if (sort === this.sortSignal()) return;
    this.sortSignal.set(sort);
    this.restart();
  }

  /**
   * The Mac's routes changed (a host listed it, or went offline): polling starts again on the new routes,
   * from the first.
   */
  setRoutes(routes: readonly MachineRoute[]) {
    if (JSON.stringify(routes) === JSON.stringify(untracked(this.routesSignal))) return;
    this.routesSignal.set(routes);
    this.preferred = 0;
    this.restart();
  }

  /** Each new snapshot is an opportunity to retry unresolved keys, even when the keys match. */
  private async loadIcons(groups: MachineSnapshot["groups"], host: string) {
    const run = ++this.iconRun;
    const selection = visibleIconKeys(groups);
    const keys = selection ? selection.split(",") : [];
    const known = new Map<string, string>();
    for (const key of keys) {
      const png = machineIconCache.peek(host, key);
      if (png) known.set(key, png);
    }
    const view = this.iconsSignal();
    if (view.keys !== selection || known.size > view.icons.size) this.iconsSignal.set({ keys: selection, icons: known });
    const daemon = () => this.connected(host);
    const active = () => run === this.iconRun && this.consumers > 0 && this.visible() && daemon() !== null;
    for (const key of keys) {
      if (!active()) return;
      const png = await machineIconCache.read(host, key, () => daemon()!.getMachineIcon(key));
      if (png && active()) {
        const current = this.iconsSignal();
        if (current.keys === selection && current.icons.get(key) !== png)
          this.iconsSignal.set({ keys: selection, icons: new Map(current.icons).set(key, png) });
      }
    }
  }
}

/** What each host last said it reads, kept across views so the list doesn't flash (data.ts `listings`). */
const listings = signal<ReadonlyMap<string, MachineEntry[] | null>>(new Map());

/** The machines each host listed (tracked): null when its list failed with none kept; absent until it answers (callers read absent as null). */
export function machineListings(): ReadonlyMap<string, MachineEntry[] | null> {
  return listings();
}

/**
 * Asks each connected host for its machines (`useMachineListings`: whenever Machine gains focus). A lost
 * connection keeps the last list; the host's own machine still shows.
 */
export function listHostMachines(serverIds: readonly string[], daemons: MachineDaemons): void {
  for (const serverId of serverIds) {
    const daemon = daemons(serverId);
    if (!daemon?.connected()) continue;
    void daemon
      .listMachines()
      .then(({ machines }) => {
        listings.set(new Map(listings()).set(serverId, machines));
      })
      .catch(() => {
        // A failed list with no earlier list reads as null (as pending does), so the host's own
        // machine still shows; an earlier list is kept.
        if (!listings().has(serverId)) listings.set(new Map(listings()).set(serverId, null));
      });
  }
}

/** Forgets every host's list (tests). */
export function resetMachineListings(): void {
  listings.set(new Map());
}
