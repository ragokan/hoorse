// What the user did to a session's Work card, kept per session on this device: whether the column is
// hidden, and which link rows are unfolded. A session with no saved choice shows the column; hiding
// it applies to that session only. Which sections are collapsed is kept for every session on this device. Not saved: an open popover or the phone sheet, which are transient
// overlays (docs/work-card.md#kept-state).
//
// Storage is NSH Storage (asynchronous), so the store hydrates after launch. `workCardStateReady()`
// turns true when the saved state has landed; the shell draws no card, column or button before that, so
// the first frame the card shows in is already in its saved state. Storage that is slow or fails must
// not hide the card for good: after WORK_CARD_STATE_WAIT_MS it draws with the defaults, and what the read
// finds later still merges in. A choice made before the read lands wins over what it read. At most
// WORK_CARD_STATE_LIMIT sessions are kept, the longest unchanged dropped first.
import { signal, Storage, untracked } from "nsh";

export const WORK_CARD_STATE_KEY = "@hoorse:work-card/session-state";
/** Sessions whose card state is kept; the longest unchanged beyond this are dropped. */
export const WORK_CARD_STATE_LIMIT = 500;
/** How long the card waits for the saved state before it draws with the defaults (storage slow or failing). */
export const WORK_CARD_STATE_WAIT_MS = 1_500;
/** Unfolded links kept per session (a session works on at most 10 watched items). */
export const WORK_CARD_UNFOLDED_LIMIT = 50;

/** One session's saved choices. A field that is absent was never chosen. */
export interface WorkCardSession {
  hidden?: boolean;
  /** Refs of the unfolded link rows, oldest first. */
  open?: readonly string[];
}

/** Sessions in the order they last changed, the most recent last. */
export type WorkCardStateMap = ReadonlyMap<string, WorkCardSession>;

/** The card's sections, each collapsible from its title. */
export const WORK_SECTIONS = ["attention", "tasks", "automations", "links", "repository"] as const;
export type WorkSection = (typeof WORK_SECTIONS)[number];

/** The storage port: NSH Storage, or a test's own. */
export interface WorkCardStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  /** Cross-window change events, where the platform has them. */
  onChange?(listener: (key: string, value: string | null) => void): void;
}

/** The map key of a session: its host and its id. */
export function workCardKey(hostId: string, sessionId: string): string {
  return `${hostId}\u0000${sessionId}`;
}

/** Keeps the most recent `limit` sessions. */
export function trimWorkCardState(state: WorkCardStateMap, limit: number = WORK_CARD_STATE_LIMIT): WorkCardStateMap {
  if (state.size <= limit) return state;
  return new Map([...state].slice(state.size - limit));
}

/** Parses the saved text; anything malformed is treated as nothing saved. */
export function parseWorkCardState(raw: string | null): WorkCardStateMap {
  const map = new Map<string, WorkCardSession>();
  if (!raw) return map;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return map;
  }
  const entries = (value as { entries?: unknown } | null)?.entries;
  if (!Array.isArray(entries)) return map;
  for (const entry of entries) {
    if (!Array.isArray(entry) || typeof entry[0] !== "string") continue;
    const saved = entry[1] as { hidden?: unknown; open?: unknown } | null;
    if (!saved || typeof saved !== "object") continue;
    const session: WorkCardSession = {
      ...(typeof saved.hidden === "boolean" ? { hidden: saved.hidden } : {}),
      ...(Array.isArray(saved.open) ? { open: saved.open.filter((ref): ref is string => typeof ref === "string").slice(-WORK_CARD_UNFOLDED_LIMIT) } : {}),
    };
    if (session.hidden !== undefined || session.open?.length) map.set(entry[0], session);
  }
  return trimWorkCardState(map);
}

/** The collapsed sections in the saved text; anything malformed is treated as none. */
export function parseCollapsedSections(raw: string | null): ReadonlySet<WorkSection> {
  if (!raw) return new Set();
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return new Set();
  }
  const collapsed = (value as { collapsed?: unknown } | null)?.collapsed;
  if (!Array.isArray(collapsed)) return new Set();
  return new Set(WORK_SECTIONS.filter((section) => collapsed.includes(section)));
}

export function serializeWorkCardState(state: WorkCardStateMap, collapsed: ReadonlySet<WorkSection> = new Set()): string {
  return JSON.stringify({ version: 1, entries: [...state], ...(collapsed.size ? { collapsed: [...collapsed] } : {}) });
}

export interface WorkCardStateStore {
  /** The saved state has landed (or there is none). Reactive. */
  ready(): boolean;
  /** Whether the column is hidden for the session: its own saved choice. Reactive. */
  hidden(hostId: string, sessionId: string): boolean;
  /** Hides or shows the session's column; saved for that session. */
  setHidden(hostId: string, sessionId: string, hidden: boolean): void;
  /** The session's unfolded link refs. Reactive. */
  unfolded(hostId: string, sessionId: string): ReadonlySet<string>;
  toggleUnfolded(hostId: string, sessionId: string, ref: string): void;
  /** Whether a section is collapsed, in every session's card. Reactive. */
  collapsed(section: WorkSection): boolean;
  toggleCollapsed(section: WorkSection): void;
  /** The raw saved map (tests). */
  snapshot(): WorkCardStateMap;
}

const NO_REFS: ReadonlySet<string> = new Set();

export function createWorkCardStateStore(
  storage: WorkCardStorage,
  limit: number = WORK_CARD_STATE_LIMIT,
  waitMs: number = WORK_CARD_STATE_WAIT_MS,
): WorkCardStateStore {
  const state = signal<WorkCardStateMap>(new Map());
  const collapsed = signal<ReadonlySet<WorkSection>>(new Set());
  const ready = signal(false);
  /** Keys changed before the read landed: their value wins over the saved one. */
  const touched = new Set<string>();
  /** Sections collapsed or expanded before the read landed, with the choice: it wins over the saved one. */
  const touchedSections = new Map<WorkSection, boolean>();
  let hydrated = false;

  const persist = () => {
    void storage.setItem(WORK_CARD_STATE_KEY, serializeWorkCardState(untracked(state), untracked(collapsed))).catch(() => {});
  };

  /** Writes a session's entry as the most recently changed (or removes it when nothing is chosen). */
  const update = (key: string, change: (current: WorkCardSession) => WorkCardSession) => {
    const current = untracked(state);
    const next = new Map(current);
    const before = next.get(key) ?? {};
    next.delete(key);
    const after = change(before);
    if (after.hidden !== undefined || after.open?.length) next.set(key, after);
    state.set(trimWorkCardState(next, limit));
    if (!hydrated) touched.add(key);
    else persist();
  };

  /** A read that throws, rejects or never answers the card must not wait for: `null` is "nothing saved". */
  const read = async (key: string): Promise<string | null> => {
    try {
      return await storage.getItem(key);
    } catch {
      return null;
    }
  };
  setTimeout(() => ready.set(true), waitMs);
  void (async () => {
    const raw = await read(WORK_CARD_STATE_KEY);
    const saved = parseWorkCardState(raw);
    const own = untracked(state);
    // What was chosen before the read landed goes last, over what was saved.
    const merged = new Map(saved);
    for (const key of touched) {
      merged.delete(key);
      const value = own.get(key);
      if (value) merged.set(key, value);
      else merged.delete(key);
    }
    const sections = new Set(parseCollapsedSections(raw));
    for (const [section, value] of touchedSections) {
      if (value) sections.add(section);
      else sections.delete(section);
    }
    hydrated = true;
    state.set(trimWorkCardState(merged, limit));
    collapsed.set(sections);
    ready.set(true);
    if (touched.size || touchedSections.size) persist();
    touched.clear();
    touchedSections.clear();
  })();

  try {
    storage.onChange?.((key, value) => {
      if (key === WORK_CARD_STATE_KEY && hydrated) {
        state.set(parseWorkCardState(value));
        collapsed.set(parseCollapsedSections(value));
      }
    });
  } catch {
    // No cross-window storage events on this platform.
  }

  return {
    ready: () => ready(),
    hidden: (hostId, sessionId) => state().get(workCardKey(hostId, sessionId))?.hidden ?? false,
    setHidden: (hostId, sessionId, hidden) => update(workCardKey(hostId, sessionId), (current) => ({ ...current, hidden })),
    unfolded: (hostId, sessionId) => {
      const open = state().get(workCardKey(hostId, sessionId))?.open;
      return open?.length ? new Set(open) : NO_REFS;
    },
    toggleUnfolded: (hostId, sessionId, ref) =>
      update(workCardKey(hostId, sessionId), (current) => {
        const open = current.open ?? [];
        const next = open.includes(ref) ? open.filter((item) => item !== ref) : [...open, ref].slice(-WORK_CARD_UNFOLDED_LIMIT);
        return { ...current, open: next };
      }),
    collapsed: (section) => collapsed().has(section),
    toggleCollapsed: (section) => {
      const next = new Set(untracked(collapsed));
      const now = !next.has(section);
      if (now) next.add(section);
      else next.delete(section);
      collapsed.set(next);
      if (!hydrated) touchedSections.set(section, now);
      else persist();
    },
    snapshot: () => state(),
  };
}

function nshStorage(): WorkCardStorage {
  return {
    getItem: (key) => Storage.getItem(key),
    setItem: (key, value) => Storage.setItem(key, value),
    onChange: (listener) => Storage.on("change", (event) => {
      if (event.key) listener(event.key, event.value ?? null);
    }),
  };
}

const store = createWorkCardStateStore(nshStorage());

/** The saved Work card state has landed; the shell draws the card only after. Reactive. */
export const workCardStateReady = (): boolean => store.ready();
/** Whether the session's Work card column is hidden by its own saved choice. Reactive. */
export const cardHidden = (hostId: string, sessionId: string): boolean => store.hidden(hostId, sessionId);
/** Hides or shows the session's column; saved. */
export const setCardHidden = (hostId: string, sessionId: string, hidden: boolean): void => store.setHidden(hostId, sessionId, hidden);
/** The session's unfolded link refs (reactive). */
export const unfoldedLinks = (hostId: string, sessionId: string): ReadonlySet<string> => store.unfolded(hostId, sessionId);
/** Unfolds or folds one link row of the session; saved. */
export const toggleLinkUnfolded = (hostId: string, sessionId: string, ref: string): void => store.toggleUnfolded(hostId, sessionId, ref);
/** Whether a section is collapsed in every session's card on this device (reactive). */
export const sectionCollapsed = (section: WorkSection): boolean => store.collapsed(section);
/** Collapses or expands a section in every session's card; saved. */
export const toggleSectionCollapsed = (section: WorkSection): void => store.toggleCollapsed(section);
