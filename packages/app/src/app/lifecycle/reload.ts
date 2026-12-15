// Soft reload (Cmd+R): wait for pending saves, then rebuild everything so each view
// re-reads from the daemon. NSH has no renderer to reload and nsh/desktop's Application.restart()
// does nothing on iOS/Android, so the entry supplies the pieces (createCoreReloader below): a
// fresh Core (new host connections and stores), the features re-registered against it, the old
// Core disposed, and this module bumps the generation the root keys its tree on. Module state the shell owns
// (the route, panel and side-panel stores) survives the remount, and composer drafts survive in
// their map as well as in Storage; what goes is everything a component held locally: text
// selection and focus, open popovers/dialogs/menus, scroll positions.
import { signal } from "nsh";
import type { Core } from "../../core";
import { rememberSelectionForRoute } from "../navigation/last-session-selection";
import { isRestorableRoute, route } from "../navigation/router";
import { STORAGE_KEYS, writeJson } from "../storage";

/** How long a reload waits for pending saves (main.ts CACHE_FLUSH_DEADLINE_MS). */
export const RELOAD_FLUSH_DEADLINE_MS = 2_000;

const generationSignal = signal(0);

/**
 * The reload generation (tracked). The root owner keys its tree on it
 * (`<Each of={[reloadGeneration()]} key={String}>`), so each bump tears the old tree down and
 * builds a new one over the fresh Core.
 */
export const reloadGeneration = (): number => generationSignal();

type ReloadFlush = () => Promise<unknown>;
const flushers = new Set<ReloadFlush>();

/** Registers a pending-save flush reloadApp awaits (App.tsx: the composer drafts). Returns the remover. */
export function registerReloadFlush(flush: ReloadFlush): () => void {
  flushers.add(flush);
  return () => {
    flushers.delete(flush);
  };
}

let perform: (() => void) | null = null;

/**
 * The root owner's rebuild, run after the flush: swap in a fresh Core and dispose the old one.
 * The generation bumps once it returns, so a rebuild that throws leaves the old tree running.
 */
export function configureAppReload(rebuild: () => void): () => void {
  perform = rebuild;
  return () => {
    if (perform === rebuild) perform = null;
  };
}

/**
 * Flushes pending saves (registered flushers, then the last route), rebuilds via the configured
 * owner and remounts the tree. Resolves false when no owner is configured (a test harness that
 * mounts the shell without one), when a reload already runs, or when the rebuild throws.
 */
let inFlight = false;

export async function reloadApp(): Promise<boolean> {
  if (inFlight || !perform) return false;
  inFlight = true;
  try {
    const current = route();
    // An archived session open is remembered as its live route (router.rememberLastRoute).
    const live =
      current.kind === "session" && current.archived
        ? { kind: "session" as const, hostId: current.hostId, sessionId: current.sessionId }
        : current;
    // An archived open is saved as its live last route (above), but never remembered as the
    // selection: ?archived=1 opens keep the last live selection (navigate-to-last-session.ts,
    // use-archived-session-exit.ts: only a released or live session is remembered).
    const rememberOnReload = !(current.kind === "session" && current.archived);
    const flush = Promise.allSettled([
      ...[...flushers].map(async (run) => run()),
      ...(isRestorableRoute(live)
        ? [
            writeJson(STORAGE_KEYS.lastRoute, live),
            ...(rememberOnReload ? [Promise.resolve(rememberSelectionForRoute(live))] : []),
          ]
        : []),
    ]);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, RELOAD_FLUSH_DEADLINE_MS);
    });
    await Promise.race([flush, deadline]);
    clearTimeout(timer);
    perform();
    generationSignal.set(generationSignal() + 1);
    return true;
  } catch (error) {
    console.error("[reload] the app could not be rebuilt:", error);
    return false;
  } finally {
    inFlight = false;
  }
}

// ---- The Core swap (shared by App.tsx and the test harnesses) ----------------------------------

export interface CoreReloaderDeps {
  /** Makes a fresh Core (not yet connected or registered). */
  makeCore: () => Core;
  /** Registers the features against a Core; returns their remover. */
  registerFeatures: (core: Core) => () => void;
  /**
   * Brings a fresh Core up to the app's current lifecycle/network state (its app-state tracker
   * starts empty; the watcher only reaches it on the next change). A failure here is logged, not
   * rolled back: the swap itself already committed.
   */
  seedAppState?: (core: Core) => void;
  /** Called with the current Core at creation and after each successful swap. */
  onCurrentChange?: (core: Core) => void;
}

export interface CoreReloader {
  /** The Core the tree reads now. */
  current(): Core;
  /**
   * Rebuilds: makes a fresh Core, registers its features and returns the new one WITHOUT
   * disposing the previous Core. The caller installs the returned Core as current first and
   * only then disposes the previous one (HoorseApp's reload perform does, in root.tsx), so no
   * effect ever observes a disposed Core as the current one. Atomic over the registration: if
   * registering the new Core's features throws, the new Core is disposed (it may already be
   * dialing), the previous Core's features are registered again, and the error is rethrown with
   * the old tree untouched (and the previous Core still current, undisposed).
   */
  recreate(): Core;
}

export function createCoreReloader(deps: CoreReloaderDeps): CoreReloader {
  let current = deps.makeCore();
  let disposeFeatures = deps.registerFeatures(current);
  deps.onCurrentChange?.(current);
  return {
    current: () => current,
    recreate() {
      const next = deps.makeCore();
      let nextDispose: () => void;
      try {
        // Off before on: some features register once until unregistered (the system feature).
        disposeFeatures();
        nextDispose = deps.registerFeatures(next);
      } catch (error) {
        next.dispose();
        try {
          disposeFeatures = deps.registerFeatures(current);
        } catch (rollbackError) {
          console.error("[reload] re-registering the previous features failed:", rollbackError);
        }
        throw error;
      }
      current = next;
      disposeFeatures = nextDispose;
      try {
        deps.seedAppState?.(next);
      } catch (error) {
        console.error("[reload] seeding the new Core's app state failed:", error);
      }
      // The previous Core is not disposed here: the caller installs this Core as current
      // first, then disposes it (see recreate's doc).
      deps.onCurrentChange?.(next);
      return next;
    },
  };
}