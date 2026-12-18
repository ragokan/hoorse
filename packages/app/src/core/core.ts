// The data layer's entry point: hosts (local + saved remotes), one HostStore per host, and the
// sidebar preferences. Create one Core for the app's lifetime and provide it with CoreContext.
import { context, platform, signal, type Accessor, type Context } from "nsh";
import type { SecureStoreModule } from "./native/secure-token-store";
import { appStateActions, applyAppStateActions, type AppState, type AppStateTarget } from "./hosts/app-state";
import { HostConnection } from "./hosts/connection";
import { CONNECTING_AFTER_FOREGROUND_MS } from "./hosts/offline-backoff";
import { HostRegistry, sortHostsByAge, type BuiltInHost, type HostEntry } from "./hosts/registry";
import { HostStore } from "./stores/host-store";
import { SidebarPrefs } from "./stores/sidebar";
import { budgetOf, createTailStore, sweepTails, TAIL_CHARS, type Budget, type TailStorage } from "./cache/tail-store";
import { createReplicaStore, REPLICA_CHARS, sweepReplicas } from "./cache/replica-store";
import { createKeptStore, KEPT_TOTAL_CHARS, sweepKept } from "./cache/kept-store";
import { deviceTailStorage, hostShare, KEPT_SHARE, PAGES_SHARE, REPLICA_SHARE } from "./cache/tail-storage";
import { preloadsHost } from "./cache/preload";

export interface Core {
  registry: HostRegistry;
  /** Every host store: local first, then saved remotes (tracked). */
  hosts: Accessor<HostStore[]>;
  host(id: string): HostStore | undefined;
  sidebar: SidebarPrefs;
  /** True for `createFixtureCore()`. */
  readonly fixture: boolean;
  /**
   * The app's lifecycle, network and wakes (hosts/app-state.ts): hides, resumes and retries every
   * host. `watchAppState(core)` calls it from NSH in the app's root component; tests call it.
   */
  setAppState(state: AppState): void;
  dispose(): void;
}

export interface CreateCoreOptions {
  /** Connect hosts as they are added (default true). */
  autoConnect?: boolean;
  /** Include the auto-detected local daemon (default true). */
  includeLocal?: boolean;
  /** The build's own host: the only one a Trustme app has (hosts/registry.ts `BuiltInHost`). */
  builtInHost?: BuiltInHost;
  /** Persist hosts and sidebar prefs in Storage (default true). */
  persist?: boolean;
  /**
   * The `hoorse-secure-store` nshm where `secureStoreFor` allows it (`loadNativeModules()`): the
   * saved hosts' passwords and route headers go to the Keychain or the Android Keystore, moved out
   * of Storage on the first read. Absent, Storage keeps them.
   */
  secureStore?: SecureStoreModule | null;
  /**
   * How long a remote host that hasn't answered reads "connecting" after the app opens or a phone
   * app comes back (default `CONNECTING_AFTER_FOREGROUND_MS`, 25 s; 0 turns it off). The window
   * follows app state: a Core that never gets `setAppState` (fixtures, dev entries, tests) never
   * opens it.
   */
  connectingWindowMs?: number;
  /**
   * Where each host's chat pages are kept (cache/tail-store.ts): default this device's
   * (`deviceTailStorage`: files where the device has a data folder, NSH Storage on the web and on phones without one, none on
   * a headless desktop); null or a Core that doesn't persist keeps none.
   */
  tails?: { storage: TailStorage; chars?: Budget; replicaChars?: Budget } | null;
  /**
   * Keep the newest page of each host's 20 newest main chats while the app is idle (cache/preload.ts).
   * Default on iOS and Android for every host, on macOS, Windows and Linux for remote hosts only
   * (`preloadsHost`; the local daemon opens in about 10 ms), never on the web. Needs `tails`.
   */
  preload?: boolean;
}

/** Applies app state changes to a Core's hosts, and the current visibility to hosts added later. */
function appStateTracker() {
  let current: AppState | null = null;
  return {
    set(state: AppState, targets: readonly AppStateTarget[]) {
      const actions = appStateActions(current, state);
      current = state;
      for (const target of targets) applyAppStateActions(target, actions);
    },
    /** A host added while the app is hidden starts hidden. */
    adopt(target: AppStateTarget) {
      if (current && current.lifecycle !== "active") target.setVisible?.(false);
    },
  };
}

/** The live Core: the local daemon plus saved remote hosts, each with its own DaemonClient. */
export function createCore(options: CreateCoreOptions = {}): Core {
  const registry = new HostRegistry({
    includeLocal: options.includeLocal,
    builtIn: options.builtInHost,
    persist: options.persist,
    secureStore: options.secureStore,
  });
  const sidebar = new SidebarPrefs(options.persist ?? true);
  const stores = new Map<string, { store: HostStore; link: HostConnection }>();
  const hostsSignal = signal<HostStore[]>([]);
  const appState = appStateTracker();
  const tails = options.tails !== undefined ? options.tails : options.persist === false ? null : deviceTailStorage();
  let disposed = false;

  function reconcile() {
    if (disposed) return;
    const entries = registry.entries();
    const ids = new Set(entries.map((entry) => entry.id));
    for (const [id, { store, link }] of stores) {
      if (ids.has(id)) continue;
      store.dispose();
      // A removed host's chat pages go with it (after the save dispose started).
      void store.clearTails();
      void link.close();
      stores.delete(id);
    }
    for (const entry of entries) {
      if (stores.has(entry.id)) continue;
      const current = (): HostEntry => registry.entry(entry.id) ?? entry;
      const link = new HostConnection(current, registry, {
        connectingWindowMs: options.connectingWindowMs ?? CONNECTING_AFTER_FOREGROUND_MS,
      });
      // The hosts share the device's cache budget (cache/tail-storage.ts `CACHE_BUDGET_CHARS`).
      const hosts = () => registry.entries().length;
      const store = new HostStore(entry.id, current, link, {
        tails: tails && createTailStore({ storage: tails.storage, key: entry.id, chars: hostShare(budgetOf(tails.chars, TAIL_CHARS), PAGES_SHARE, hosts) }),
        replica: tails && createReplicaStore(tails.storage, entry.id, hostShare(budgetOf(tails.replicaChars, REPLICA_CHARS), REPLICA_SHARE, hosts)),
        kept: tails && createKeptStore(tails.storage, entry.id, hostShare(KEPT_TOTAL_CHARS, KEPT_SHARE, hosts)),
      });
      stores.set(entry.id, { store, link });
      if (tails && preloadsHost(platform.os, entry.kind, options.preload)) store.startPreload();
      appState.adopt(link);
      appState.adopt(store);
      if (options.autoConnect ?? true) void link.connect().catch(() => {});
    }
    hostsSignal.set(entries.map((entry) => stores.get(entry.id)!.store));
  }

  const stop = registry.onChange(reconcile);
  // A moved host (new address, password or serverId) gets a new client.
  const stopConnections = registry.onConnectionChange((id, before) => {
    const connected = stores.get(id);
    const next = registry.entry(id);
    if (!connected || !next || disposed) return;
    if (before.url !== next.url || before.password !== next.password || before.serverId !== next.serverId)
      void connected.store.clearTails();
    void connected.link.reconnect().catch(() => {});
  });
  reconcile();
  // Pages of a host no longer saved (removed while another build ran) go once the saved hosts load.
  if (tails)
    void registry.ready
      .then(async () => {
        const saved = () => registry.entries().map((entry) => entry.id);
        await sweepTails(tails.storage, saved);
        await sweepReplicas(tails.storage, saved);
        await sweepKept(tails.storage, saved);
      })
      .catch((failure: unknown) => console.warn("OpenCode stored chat pages could not be removed", failure));

  return {
    registry,
    hosts: () => hostsSignal(),
    host: (id) => hostsSignal().find((store) => store.id === id),
    sidebar,
    fixture: false,
    setAppState(state) {
      if (!disposed) appState.set(state, [...stores.values()].flatMap((entry) => [entry.link, entry.store]));
    },
    dispose() {
      disposed = true;
      stop();
      stopConnections();
      for (const { store, link } of stores.values()) {
        store.dispose();
        void link.close();
      }
      stores.clear();
      hostsSignal.set([]);
    },
  };
}

/** Assembles a Core over given host stores (fixtures, tests). */
export function coreFromStores(input: {
  stores: HostStore[];
  registry?: HostRegistry;
  sidebar?: SidebarPrefs;
  fixture?: boolean;
}): Core {
  const hostsSignal = signal(input.stores);
  const appState = appStateTracker();
  return {
    registry: input.registry ?? new HostRegistry({ includeLocal: false, persist: false }),
    hosts: () => hostsSignal(),
    host: (id) => hostsSignal().find((store) => store.id === id),
    sidebar: input.sidebar ?? new SidebarPrefs(false),
    fixture: input.fixture ?? false,
    setAppState(state) {
      appState.set(state, hostsSignal().flatMap((store) => [store.link, store]));
    },
    dispose() {
      for (const store of hostsSignal()) {
        store.dispose();
        void store.link.close();
      }
      hostsSignal.set([]);
    },
  };
}

/**
 * Every host store, oldest first (tracked). The sidebar surfaces
 * (Usage, …) default to the first: the local host, which predates any saved one. `core.hosts()`
 * keeps its order (local first, then saved remotes).
 */
export function hostsByAge(core: Core): HostStore[] {
  return sortHostsByAge(core.hosts(), (host) => host.entry());
}

export const CoreContext: Context<Core | null> = context<Core | null>(null);

/** The Core provided above (read it in a component body, not in a handler). */
export function useCore(): Core {
  const core = CoreContext();
  if (!core) throw new Error("useCore() needs a <CoreContext.Provider value={core}> above it.");
  return core;
}
