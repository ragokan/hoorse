// The last session selection: the session (or new-session draft) the user was last on, kept
// across launches under "hoorse:last-session-selection" so startup, Settings return and the
// daemon-outdated callout can find its host while another route (History, Machine, Settings) is
// showing. In nsh the stored serverId is the Core host id: routes name hosts by it
// (navigation/routes.ts).
import { signal, Storage, untracked } from "nsh";
import { isRecord } from "@hoorse/protocol/guards";
import { STORAGE_KEYS } from "../storage";
import type { Route } from "./routes";

/** The storage key, in STORAGE_KEYS like the other shell keys. */
export const LAST_SESSION_SELECTION_STORAGE_KEY = STORAGE_KEYS.lastSessionSelection;

export interface LastSessionSelectionStorage {
  read(): Promise<string | null>;
  write(value: string): Promise<void>;
  clear(): Promise<void>;
}

export interface SessionSelectionRef {
  serverId: string;
  sessionID: string;
}

export type LastSessionSelection =
  | (SessionSelectionRef & { parentSession?: SessionSelectionRef | null })
  | {
      serverId: string;
      newSession: { folder: string; draftId?: string; draftServerId?: string };
    };

/** What a catalog entry gives the reconcile: id, parent, archived time. */
export interface LastSessionCatalogEntry {
  id: string;
  parentID?: string;
  time: { archived?: number };
}

export interface LastSessionSelectionStore {
  /** The selection (reactive), or null before hydration and when none is remembered. */
  getSelection(): LastSessionSelection | null;
  isHydrated(): boolean;
  hydrate(): Promise<void>;
  remember(next: LastSessionSelection | null): void;
  captureParent(serverId: string, catalog: readonly LastSessionCatalogEntry[]): void;
  reconcileSessions(catalog: readonly LastSessionCatalogEntry[], ready: boolean): void;
}

// A trimmed, non-empty id: the trimmed text is what a selection keeps.
function trimmedId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function sessionRef(value: unknown): SessionSelectionRef | null {
  if (!isRecord(value)) return null;
  const serverId = trimmedId(value.serverId);
  const sessionID = trimmedId(value.sessionID);
  return serverId && sessionID ? { serverId, sessionID } : null;
}

/**
 * The stored shape: the session branch first (a record naming both reads as
 * the session), unknown keys dropped, ids trimmed. Null for anything malformed (including a session
 * whose parent is neither a session ref nor null).
 */
export function parseLastSessionSelection(value: unknown): LastSessionSelection | null {
  if (!isRecord(value)) return null;
  const serverId = trimmedId(value.serverId);
  const sessionID = trimmedId(value.sessionID);
  if (serverId && sessionID) {
    if (!("parentSession" in value) || value.parentSession === undefined) return { serverId, sessionID };
    if (value.parentSession === null) return { serverId, sessionID, parentSession: null };
    const parent = sessionRef(value.parentSession);
    if (parent) return { serverId, sessionID, parentSession: parent };
  }
  if (!serverId || !isRecord(value.newSession)) return null;
  const { folder, draftId, draftServerId } = value.newSession;
  if (typeof folder !== "string") return null;
  if (draftId !== undefined && typeof draftId !== "string") return null;
  if (draftServerId !== undefined && typeof draftServerId !== "string") return null;
  return {
    serverId,
    newSession: {
      folder,
      ...(draftId !== undefined ? { draftId } : {}),
      ...(draftServerId !== undefined ? { draftServerId } : {}),
    },
  };
}

function parseStoredSessionSelection(stored: string | null): LastSessionSelection | null {
  if (!stored) return null;
  try {
    return parseLastSessionSelection(JSON.parse(stored) as unknown);
  } catch {
    return null;
  }
}

function sameSelection(left: LastSessionSelection | null, right: LastSessionSelection | null): boolean {
  if (!left || !right) return left === right;
  if (left.serverId !== right.serverId) return false;
  if ("newSession" in left) {
    return (
      "newSession" in right &&
      left.newSession.folder === right.newSession.folder &&
      left.newSession.draftServerId === right.newSession.draftServerId &&
      left.newSession.draftId === right.newSession.draftId
    );
  }
  return (
    "sessionID" in right &&
    left.sessionID === right.sessionID &&
    left.parentSession?.serverId === right.parentSession?.serverId &&
    left.parentSession?.sessionID === right.parentSession?.sessionID
  );
}

export function createLastSessionSelectionStore(storage: LastSessionSelectionStorage): LastSessionSelectionStore {
  const selection = signal<LastSessionSelection | null>(null);
  const hydrated = signal(false);
  let hydrationPromise: Promise<void> | null = null;
  let revision = 0;

  function setSelection(next: LastSessionSelection | null): void {
    if (untracked(hydrated) && sameSelection(untracked(selection), next)) return;
    selection.set(next);
    revision += 1;
    // sessionID is opaque; do not parse this persisted selection back into a path.
    try {
      const persisted = next ? storage.write(JSON.stringify(next)) : storage.clear();
      // The saved selection is a convenience; if the write or clear fails, the in-memory selection stays authoritative.
      void persisted.catch(() => {});
    } catch {
      // Same: the in-memory selection stays authoritative.
    }
  }

  function remember(next: LastSessionSelection | null): void {
    if (next === null) {
      setSelection(null);
      return;
    }
    const normalized = parseLastSessionSelection(next);
    if (!normalized) return;
    const current = untracked(selection);
    if (
      current &&
      "sessionID" in current &&
      "sessionID" in normalized &&
      current.serverId === normalized.serverId &&
      current.sessionID === normalized.sessionID
    )
      return;
    setSelection(normalized);
  }

  function reconcileSessions(catalog: readonly LastSessionCatalogEntry[], ready: boolean): void {
    const current = untracked(selection);
    if (!current || "newSession" in current) return;
    const sessionID = current.sessionID;
    const session = catalog.find((info) => info.id === sessionID);
    if (session && !session.time.archived) {
      setSelection({
        ...current,
        parentSession: session.parentID ? { serverId: current.serverId, sessionID: session.parentID } : null,
      });
      return;
    }
    if (!session?.time.archived && !ready) return;
    const parentID = session?.parentID ?? current.parentSession?.sessionID;
    const parent = catalog.find((info) => info.id === parentID);
    setSelection(parent && !parent.time.archived ? { serverId: current.serverId, sessionID: parent.id } : null);
  }

  function captureParent(serverId: string, catalog: readonly LastSessionCatalogEntry[]): void {
    const current = untracked(selection);
    if (!current || "newSession" in current || current.serverId !== serverId) return;
    const session = catalog.find((info) => info.id === current.sessionID);
    if (!session) return;
    setSelection({
      ...current,
      parentSession: session.parentID ? { serverId, sessionID: session.parentID } : null,
    });
  }

  function hydrate(): Promise<void> {
    if (hydrationPromise) return hydrationPromise;
    const hydrationRevision = revision;
    hydrationPromise = (async () => {
      try {
        const stored = await storage.read();
        if (revision === hydrationRevision) {
          const parsed = parseStoredSessionSelection(stored);
          selection.set(parsed);
          if (stored !== null && parsed === null) {
            // The saved selection is a convenience; if the write or clear fails, the in-memory selection stays authoritative.
            try {
              void storage.clear().catch(() => {});
            } catch {
              // Same as above.
            }
          }
        }
      } catch {
        if (revision === hydrationRevision) selection.set(null);
      } finally {
        hydrated.set(true);
      }
    })();
    return hydrationPromise;
  }

  return {
    getSelection: () => selection(),
    isHydrated: () => hydrated(),
    hydrate,
    remember,
    captureParent,
    reconcileSessions,
  };
}

// ── The app's selection ───────────────────────────────────────────────────────────────────────────

const selectionStore = createLastSessionSelectionStore({
  read: () => Storage.getItem(STORAGE_KEYS.lastSessionSelection),
  write: (value) => Storage.setItem(STORAGE_KEYS.lastSessionSelection, value),
  clear: () => Storage.removeItem(STORAGE_KEYS.lastSessionSelection),
});
void selectionStore.hydrate();

/** The app's last-session selection store. */
export const lastSessionSelectionStore: LastSessionSelectionStore = selectionStore;

/** The remembered selection (reactive): a live session or a new-session draft, else null. */
export function lastSessionSelection(): LastSessionSelection | null {
  return selectionStore.getSelection();
}

/** Whether the stored selection has been read yet (reactive). */
export function lastSessionSelectionHydrated(): boolean {
  return selectionStore.isHydrated();
}

/** Reads the stored selection (already running from module load; the same promise). */
export function loadLastSessionSelection(): Promise<void> {
  return selectionStore.hydrate();
}

/**
 * What a route remembers (rememberSessionRoute): a live session its { hostId, sessionId }, a new
 * session its folder and draft (the folder defaulting to ""); anything else — History,
 * Machine, Settings, a folder route, and History's read-only archived open — remembers nothing and
 * keeps the earlier selection.
 */
export function selectionForRoute(route: Route): LastSessionSelection | null {
  if (route.kind === "session" && !route.archived) return { serverId: route.hostId, sessionID: route.sessionId };
  if (route.kind === "new") {
    return {
      serverId: route.hostId,
      newSession: {
        folder: route.folder ?? "",
        ...(route.draftId !== undefined ? { draftId: route.draftId } : {}),
        ...(route.draftHostId !== undefined ? { draftServerId: route.draftHostId } : {}),
      },
    };
  }
  return null;
}

/** The route a selection reopens (buildLastSessionRoute): Settings return and startup share it. */
export function routeForSelection(selection: LastSessionSelection): Route {
  if ("newSession" in selection) {
    const { folder, draftId, draftServerId } = selection.newSession;
    return {
      kind: "new",
      hostId: selection.serverId,
      ...(folder ? { folder } : {}),
      ...(draftId !== undefined ? { draftId } : {}),
      ...(draftServerId !== undefined ? { draftHostId: draftServerId } : {}),
    };
  }
  return { kind: "session", hostId: selection.serverId, sessionId: selection.sessionID };
}

/** Remembers a route's selection when it has one (see selectionForRoute); a no-op otherwise. */
export function rememberSelectionForRoute(route: Route): void {
  const selection = selectionForRoute(route);
  if (selection) selectionStore.remember(selection);
}

/** What reconcileLastSessionSelection reads of a host (a Core HostStore is one). */
export interface LastSessionSelectionHost {
  id: string;
}

/**
 * The reconcile on host removal and on archive/delete, for a caller that has read its hosts and the
 * selected host's catalog (tracked): a remembered host that is gone once the registry has loaded
 * clears the selection, for either shape (getLastSessionTarget checks the host first); a present
 * host's new-session selection is never reconciled against the catalog, a session selection is.
 * Before hydration nothing changes.
 */
export function reconcileLastSessionSelection(input: {
  hosts: readonly LastSessionSelectionHost[];
  registryLoaded: boolean;
  catalog: readonly LastSessionCatalogEntry[];
  ready: boolean;
}): void {
  if (!selectionStore.isHydrated()) return;
  const current = selectionStore.getSelection();
  if (!current) return;
  if (!input.hosts.some((host) => host.id === current.serverId)) {
    if (input.registryLoaded) selectionStore.remember(null);
    return;
  }
  if ("newSession" in current) return;
  selectionStore.reconcileSessions(input.catalog, input.ready);
}
