// Per-session side panel state (FolderSidePanel: closable tabs after the fixed Files and Git tabs, the active tab, the preview
// tab, whether the column is open) and one width for every folder. Stored under
// STORAGE_KEYS.sidePanel. The scope is the exact {hostId, folder, sessionId} (docs/side-panel.md):
// sessions sharing a folder never share a panel, and a folder screen's panel has sessionId null.
import { batch, signal, Storage, untracked } from "nsh";
import { clampSidePanelWidth, SIDE_PANEL_DEFAULT_WIDTH, SIDE_PANEL_MIN_WIDTH } from "../constants";
import { setFocusMode } from "../layout/panel-state";
import { isRecord } from "@hoorse/protocol/guards";
import { removeJson, STORAGE_KEYS, writeJson } from "../storage";
import { sidePanelPresentation, type SidePanelPresentation } from "./presentation";
import { panelTabKind, resourceKeyOf } from "./tab-kinds";

/** The session (or folder screen) a side panel belongs to. */
export interface SidePanelScope {
  hostId: string;
  /** The folder's absolute path. */
  folder: string;
  /** The session whose panel this is; null on a folder screen. */
  sessionId: string | null;
}

/** What a tab shows: its kind (a registered PanelTabKind) and the kind's own fields. */
export interface PanelTarget {
  kind: string;
  [field: string]: unknown;
}

/** A value that survives JSON: what a tab's state may hold. */
export type JsonValue = null | boolean | number | string | readonly JsonValue[] | { readonly [key: string]: JsonValue };

export interface PanelTab {
  id: string;
  target: PanelTarget;
  /** The tab's own state: its kind's to read and write, saved with the tab. */
  state?: JsonValue;
}

/** Files' own state, which no closable tab holds. */
export interface FixedTabStates {
  files?: JsonValue;
}

export interface FolderSidePanel {
  /** The closable tabs, in the order they opened (Files and Git come first and are not here). */
  tabs: readonly PanelTab[];
  /** `files`, `git` or the id of one of `tabs`. */
  activeTabId: string;
  /** The tab the next look-up from Files replaces. */
  previewTabId: string | null;
  /** The column is showing. */
  open: boolean;
  /** Files' own state (sort, collapsed sections). */
  fixedTabStates?: FixedTabStates;
}

export const FILES_TAB_ID = "files";
export const GIT_TAB_ID = "git";
export const WORK_TAB_ID = "work";

export const EMPTY_SIDE_PANEL: FolderSidePanel = { tabs: [], activeTabId: FILES_TAB_ID, previewTabId: null, open: false };

const NO_FIXED_TABS: ReadonlySet<string> = new Set();

interface State {
  panels: Readonly<Record<string, FolderSidePanel>>;
  width: number;
}

export function scopeKey(scope: SidePanelScope): string {
  return `${scope.hostId}\u0000${scope.folder}\u0000${scope.sessionId ?? ""}`;
}

/** The fixed tab a target stands for (`fixedTabIdFor`): Files, Git (the Changes kind) or Work. */
export function fixedTabIdFor(target: PanelTarget): string | null {
  return target.kind === "files" ? FILES_TAB_ID : target.kind === "changes" ? GIT_TAB_ID : target.kind === "work" ? WORK_TAB_ID : null;
}

export function isFixedTabId(tabId: string): boolean {
  return tabId === FILES_TAB_ID || tabId === GIT_TAB_ID || tabId === WORK_TAB_ID;
}

/**
 * Every tab in order: Files, Git, Work when it is shown for the scope, then the closable tabs.
 * `shownFixedTabs` is the scope's shown fixed tabs (`fixedTabsShown`).
 */
export function orderedTabIds(panel: FolderSidePanel, shownFixedTabs: ReadonlySet<string> = NO_FIXED_TABS): string[] {
  return [FILES_TAB_ID, GIT_TAB_ID, ...(shownFixedTabs.has(WORK_TAB_ID) ? [WORK_TAB_ID] : []), ...panel.tabs.map((t) => t.id)];
}

function createTabId(): string {
  return `tab_${globalThis.crypto.randomUUID()}`;
}

/** The pane of a folder's workspace that has the user (not saved). */
export type SidePanelFocus = "chat" | "panel";

export interface OpenInSidePanelInput {
  scope: SidePanelScope;
  target: PanelTarget;
  /** A look-up from Files: it goes into the preview tab. */
  preview?: boolean;
  /** Reveal the panel too (default true): the column, or the sheet where it presents as one (revealSidePanel). */
  reveal?: boolean;
}

/** The side-panel store. */
export interface SidePanelStore {
  /** A folder's panel, reactive. */
  sidePanel(scope: SidePanelScope): FolderSidePanel;
  /** The folder's focus (reactive). */
  sidePanelFocus(scope: SidePanelScope): SidePanelFocus;
  setSidePanelFocus(scope: SidePanelScope, focus: SidePanelFocus): void;
  openInSidePanel(input: OpenInSidePanelInput): string;
  addSidePanelTabs(scope: SidePanelScope, targets: readonly PanelTarget[]): string[];
  sidePanelTabState(scope: SidePanelScope, tabId: string): JsonValue | undefined;
  setSidePanelTabState(scope: SidePanelScope, tabId: string, state: JsonValue | undefined): void;
  selectSidePanelTab(scope: SidePanelScope, tabId: string): void;
  closeSidePanelTabs(scope: SidePanelScope, tabIds: readonly string[]): void;
  selectRelativeSidePanelTab(scope: SidePanelScope, delta: number): void;
  /** The fixed tabs shown in the scope's panel (Work is shown while its session has content). */
  fixedTabsShown(scope: SidePanelScope): ReadonlySet<string>;
  /** Shows or hides a fixed tab in the scope's panel (Work: gone while selected selects Files). */
  setFixedTabShown(scope: SidePanelScope, tabId: string, shown: boolean): void;
  activeSidePanelFile(scope: SidePanelScope): { path: string; lineStart?: number; lineEnd?: number } | null;
  setSidePanelOpen(scope: SidePanelScope, open: boolean): void;
  toggleSidePanel(scope: SidePanelScope): void;
  sidePanelSheetOpen(scope: SidePanelScope): boolean;
  setSidePanelSheetOpen(scope: SidePanelScope, open: boolean): void;
  revealSidePanel(scope: SidePanelScope): void;
  hideSidePanel(scope: SidePanelScope, presentation?: SidePanelPresentation): void;
  setSidePanelWidth(width: number): void;
  shownSidePanelWidth(folderWidth: number): number;
  purgeSidePanel(scope: SidePanelScope): void;
  /** Reads the saved panels and width. Idempotent. */
  loadSidePanels(): Promise<void>;
}

function createSidePanelStore(): SidePanelStore {
  const state = signal<State>({ panels: {}, width: SIDE_PANEL_DEFAULT_WIDTH });
  const focusByScope = signal<ReadonlyMap<string, SidePanelFocus>>(new Map());
  const sheetOpenKeys = signal<ReadonlySet<string>>(new Set());
  /** The fixed tabs shown per scope (not saved): Work is shown while the session has work content. */
  const shownFixedTabs = signal<ReadonlyMap<string, ReadonlySet<string>>>(new Map());
  let loaded = false;

  const shownFixedFor = (scope: SidePanelScope): ReadonlySet<string> => {
    const set = shownFixedTabs().get(scopeKey(scope));
    return set && set.size ? set : NO_FIXED_TABS;
  };
  const shownFixedForUntracked = (scope: SidePanelScope): ReadonlySet<string> =>
    untracked(shownFixedTabs).get(scopeKey(scope)) ?? NO_FIXED_TABS;

  function save() {
    const s = state();
    const panels: Record<string, FolderSidePanel> = {};
    for (const [key, panel] of Object.entries(s.panels)) {
      const tabs = panel.tabs.filter((t) => fixedTabIdFor(t.target) === null && panelTabKind(t.target.kind)?.persist !== false);
      const ids = new Set(tabs.map((t) => t.id));
      panels[key] = {
        tabs,
        activeTabId: isFixedTabId(panel.activeTabId) || ids.has(panel.activeTabId) ? panel.activeTabId : FILES_TAB_ID,
        previewTabId: panel.previewTabId && ids.has(panel.previewTabId) ? panel.previewTabId : null,
        open: panel.open,
        ...(panel.fixedTabStates && Object.keys(panel.fixedTabStates).length ? { fixedTabStates: panel.fixedTabStates } : {}),
      };
    }
    void writeJson(STORAGE_KEYS.sidePanel, { version: 1, width: s.width, panels });
  }

  function setPanel(scope: SidePanelScope, update: (panel: FolderSidePanel) => FolderSidePanel) {
    const s = state();
    const key = scopeKey(scope);
    const current = s.panels[key] ?? EMPTY_SIDE_PANEL;
    const next = update(current);
    if (next === current) return;
    state.set({ ...s, panels: { ...s.panels, [key]: next } });
    save();
  }

  function sidePanel(scope: SidePanelScope): FolderSidePanel {
    return state().panels[scopeKey(scope)] ?? EMPTY_SIDE_PANEL;
  }

  function fixedTabsShown(scope: SidePanelScope): ReadonlySet<string> {
    return shownFixedFor(scope);
  }

  /**
   * Shows or hides a fixed tab in the scope's panel. Work exists for session scopes only. When the
   * tab leaves while it is selected, Files takes the selection.
   */
  function setFixedTabShown(scope: SidePanelScope, tabId: string, shown: boolean): void {
    if (tabId !== WORK_TAB_ID || scope.sessionId === null) return;
    const key = scopeKey(scope);
    const current = untracked(shownFixedTabs);
    const has = current.get(key)?.has(tabId) ?? false;
    // An empty set records that this scope's Work visibility is known (hidden); a missing key means unknown yet.
    if (has !== shown || !current.has(key)) {
      const tabs = new Set(current.get(key) ?? []);
      if (shown) tabs.add(tabId);
      else tabs.delete(tabId);
      const next = new Map(current);
      next.set(key, tabs);
      shownFixedTabs.set(next);
    }
    if (!shown) {
      // The tab is gone (or was never shown this run, e.g. a saved active Work tab with no content).
      const panel = untracked(() => sidePanel(scope));
      if (panel.activeTabId === tabId) setPanel(scope, (current) => (current.activeTabId === tabId ? { ...current, activeTabId: FILES_TAB_ID } : current));
    }
  }

  function sidePanelFocus(scope: SidePanelScope): SidePanelFocus {
    return focusByScope().get(scopeKey(scope)) ?? "chat";
  }

  function setSidePanelFocus(scope: SidePanelScope, focus: SidePanelFocus): void {
    const key = scopeKey(scope);
    const current = untracked(focusByScope);
    if ((current.get(key) ?? "chat") === focus) return;
    const next = new Map(current);
    if (focus === "chat") next.delete(key);
    else next.set(key, focus);
    focusByScope.set(next);
  }

  function sidePanelSheetOpen(scope: SidePanelScope): boolean {
    return sheetOpenKeys().has(scopeKey(scope));
  }

  function setSidePanelSheetOpen(scope: SidePanelScope, open: boolean): void {
    const key = scopeKey(scope);
    const current = untracked(sheetOpenKeys);
    if (current.has(key) === open) return;
    const next = new Set(current);
    if (open) next.add(key);
    else next.delete(key);
    sheetOpenKeys.set(next);
  }

  function revealSidePanel(scope: SidePanelScope): void {
    if (untracked(sidePanelPresentation) === "column") {
      batch(() => {
        setSidePanelOpen(scope, true);
        setFocusMode(false);
      });
    } else setSidePanelSheetOpen(scope, true);
  }

  function hideSidePanel(scope: SidePanelScope, presentation: SidePanelPresentation = untracked(sidePanelPresentation)): void {
    batch(() => {
      if (presentation === "column") setSidePanelOpen(scope, false);
      else setSidePanelSheetOpen(scope, false);
      setSidePanelFocus(scope, "chat");
    });
  }

  /**
   * Shows `target` in the folder's side panel: selects the tab that already shows its resource, else
   * fills the preview tab (`preview`) or adds a tab, then reveals the panel unless `reveal: false`.
   * Returns the tab id.
   */
  function openInSidePanel(input: OpenInSidePanelInput): string {
    let shown = "";
    setPanel(input.scope, (panel) => {
      const open = panel.open;
      const fixed = fixedTabIdFor(input.target);
      if (fixed) {
        const visible = fixed === FILES_TAB_ID || fixed === GIT_TAB_ID || shownFixedForUntracked(input.scope).has(fixed);
        shown = visible ? fixed : FILES_TAB_ID;
        return { ...panel, activeTabId: shown, open };
      }
      const key = resourceKeyOf(input.target);
      const existing = panel.tabs.find((t) => resourceKeyOf(t.target) === key);
      if (existing) {
        shown = existing.id;
        const previewTabId = !input.preview && panel.previewTabId === existing.id ? null : panel.previewTabId;
        return { ...panel, tabs: panel.tabs.map((t) => (t.id === existing.id ? { ...t, target: input.target } : t)), activeTabId: existing.id, previewTabId, open };
      }
      const preview = panel.previewTabId ? panel.tabs.find((t) => t.id === panel.previewTabId) : undefined;
      if (input.preview && preview) {
        shown = preview.id;
        return {
          ...panel,
          tabs: panel.tabs.map((t) => (t.id === preview.id ? { id: t.id, target: input.target } : t)),
          activeTabId: preview.id,
          open,
        };
      }
      const tab: PanelTab = { id: createTabId(), target: input.target };
      shown = tab.id;
      return {
        ...panel,
        tabs: [...panel.tabs, tab],
        activeTabId: tab.id,
        previewTabId: input.preview ? tab.id : panel.previewTabId,
        open,
      };
    });
    if (input.reveal !== false) revealSidePanel(input.scope);
    if (untracked(() => panelTabKind(input.target.kind))?.focusOnOpen) setSidePanelFocus(input.scope, "panel");
    return shown;
  }

  /**
   * Adds a tab for each target no tab shows yet, after the others, and changes nothing else.
   * Returns each target's tab id, in order.
   */
  function addSidePanelTabs(scope: SidePanelScope, targets: readonly PanelTarget[]): string[] {
    const ids: string[] = [];
    setPanel(scope, (panel) => {
      const byResource = new Map(panel.tabs.map((t) => [resourceKeyOf(t.target), t.id] as const));
      const added: PanelTab[] = [];
      for (const target of targets) {
        const fixed = fixedTabIdFor(target);
        if (fixed) {
          ids.push(fixed);
          continue;
        }
        const key = resourceKeyOf(target);
        const existing = byResource.get(key);
        if (existing) {
          ids.push(existing);
          continue;
        }
        const tab: PanelTab = { id: createTabId(), target };
        byResource.set(key, tab.id);
        added.push(tab);
        ids.push(tab.id);
      }
      return added.length ? { ...panel, tabs: [...panel.tabs, ...added] } : panel;
    });
    return ids;
  }

  function sidePanelTabState(scope: SidePanelScope, tabId: string): JsonValue | undefined {
    const panel = sidePanel(scope);
    if (tabId === FILES_TAB_ID) return panel.fixedTabStates?.files;
    return panel.tabs.find((t) => t.id === tabId)?.state;
  }

  function setSidePanelTabState(scope: SidePanelScope, tabId: string, tabState: JsonValue | undefined): void {
    setPanel(scope, (panel) => {
      if (isFixedTabId(tabId)) {
        if (tabId !== FILES_TAB_ID) return panel;
        if (panel.fixedTabStates?.files === tabState) return panel;
        const fixedTabStates: FixedTabStates = { ...panel.fixedTabStates };
        if (tabState === undefined) delete fixedTabStates.files;
        else fixedTabStates.files = tabState;
        return { ...panel, fixedTabStates };
      }
      const at = panel.tabs.findIndex((t) => t.id === tabId);
      const tab = panel.tabs[at];
      if (!tab || tab.state === tabState) return panel;
      const tabs = panel.tabs.slice();
      const next: PanelTab = { id: tab.id, target: tab.target };
      if (tabState !== undefined) next.state = tabState;
      tabs[at] = next;
      return { ...panel, tabs };
    });
  }

  function selectSidePanelTab(scope: SidePanelScope, tabId: string): void {
    setPanel(scope, (panel) =>
      panel.activeTabId === tabId || !orderedTabIds(panel, shownFixedForUntracked(scope)).includes(tabId) ? panel : { ...panel, activeTabId: tabId },
    );
  }

  /**
   * Removes closable tabs at once; an active one hands over to its neighbour (the next, else the
   * previous). For a user's close (button, ⌘W) use `requestCloseSidePanelTab`, which runs the kind's
   * `beforeClose` first.
   */
  function closeSidePanelTabs(scope: SidePanelScope, tabIds: readonly string[]): void {
    let closedSelected = false;
    setPanel(scope, (panel) => {
      const closing = new Set(tabIds.filter((id) => !isFixedTabId(id)));
      if (!panel.tabs.some((t) => closing.has(t.id))) return panel;
      const order = orderedTabIds(panel, shownFixedForUntracked(scope));
      let activeTabId = panel.activeTabId;
      if (closing.has(activeTabId)) {
        closedSelected = true;
        const at = order.indexOf(activeTabId);
        const after = order.slice(at + 1).find((id) => !closing.has(id));
        const before = order.slice(0, at).reverse().find((id) => !closing.has(id));
        activeTabId = after ?? before ?? FILES_TAB_ID;
      }
      return {
        ...panel,
        tabs: panel.tabs.filter((t) => !closing.has(t.id)),
        activeTabId,
        previewTabId: panel.previewTabId && closing.has(panel.previewTabId) ? null : panel.previewTabId,
      };
    });
    if (closedSelected) setSidePanelFocus(scope, "chat");
  }

  /** Moves the selection `delta` tabs along Files, Git, Work (when shown), then the closable tabs, wrapping around. */
  function selectRelativeSidePanelTab(scope: SidePanelScope, delta: number): void {
    setPanel(scope, (panel) => {
      const order = orderedTabIds(panel, shownFixedForUntracked(scope));
      const at = Math.max(0, order.indexOf(panel.activeTabId));
      const next = order[(at + delta + order.length * 8) % order.length]!;
      return next === panel.activeTabId ? panel : { ...panel, activeTabId: next };
    });
  }

  /**
   * The file the scope's active tab shows (reactive): a `file` tab's path and lines, else null.
   * The header's editor buttons open the folder at it (FolderEditorButtons `activeFile`).
   */
  function activeSidePanelFile(scope: SidePanelScope): { path: string; lineStart?: number; lineEnd?: number } | null {
    const panel = sidePanel(scope);
    const target = panel.tabs.find((t) => t.id === panel.activeTabId)?.target;
    if (!target || target.kind !== "file" || typeof target.path !== "string") return null;
    const lineStart = typeof target.lineStart === "number" ? target.lineStart : undefined;
    const lineEnd = typeof target.lineEnd === "number" ? target.lineEnd : undefined;
    return { path: target.path, ...(lineStart === undefined ? {} : { lineStart }), ...(lineEnd === undefined ? {} : { lineEnd }) };
  }

  function setSidePanelOpen(scope: SidePanelScope, open: boolean): void {
    setPanel(scope, (panel) => (panel.open === open ? panel : { ...panel, open }));
  }

  function toggleSidePanel(scope: SidePanelScope): void {
    setPanel(scope, (panel) => ({ ...panel, open: !panel.open }));
  }

  function setSidePanelWidth(width: number): void {
    const next = Math.max(SIDE_PANEL_MIN_WIDTH, Math.round(width));
    if (state().width === next) return;
    state.set({ ...state(), width: next });
    save();
  }

  function shownSidePanelWidth(folderWidth: number): number {
    return clampSidePanelWidth({ requestedWidth: state().width, folderWidth });
  }

  /** Forgets a folder (archived). */
  function purgeSidePanel(scope: SidePanelScope): void {
    const s = state();
    const key = scopeKey(scope);
    setSidePanelSheetOpen(scope, false);
    const shown = untracked(shownFixedTabs);
    if (shown.has(key)) {
      const nextShown = new Map(shown);
      nextShown.delete(key);
      shownFixedTabs.set(nextShown);
    }
    if (!(key in s.panels)) return;
    const panels = { ...s.panels };
    delete panels[key];
    state.set({ ...s, panels });
    save();
  }

  /**
   * Reads the saved panels and width. Idempotent. A malformed record, or text that isn't JSON, is
   * discarded whole and its key removed.
   */
  async function loadSidePanels(): Promise<void> {
    if (loaded) return;
    loaded = true;
    const raw = await Storage.getItem(STORAGE_KEYS.sidePanel).catch(() => null);
    if (raw == null) return;
    const saved = parseSavedPanels(parseJson(raw));
    if (!saved) {
      void removeJson(STORAGE_KEYS.sidePanel);
      return;
    }
    // A saved active Work tab for a scope whose Work visibility is already known to be hidden falls
    // back to Files; for an unknown scope it stays until the session reports (setFixedTabShown).
    const shown = untracked(shownFixedTabs);
    const panels: Record<string, FolderSidePanel> = {};
    for (const [key, panel] of Object.entries(saved.panels)) {
      const active = panel.activeTabId;
      const hiddenFixed = active === WORK_TAB_ID && shown.has(key) && !shown.get(key)!.has(WORK_TAB_ID);
      panels[key] = hiddenFixed ? { ...panel, activeTabId: FILES_TAB_ID } : panel;
    }
    batch(() => state.set({ panels: { ...panels, ...state().panels }, width: saved.width }));
  }

  return {
    sidePanel,
    sidePanelFocus,
    setSidePanelFocus,
    openInSidePanel,
    addSidePanelTabs,
    sidePanelTabState,
    setSidePanelTabState,
    selectSidePanelTab,
    closeSidePanelTabs,
    selectRelativeSidePanelTab,
    fixedTabsShown,
    setFixedTabShown,
    activeSidePanelFile,
    setSidePanelOpen,
    toggleSidePanel,
    sidePanelSheetOpen,
    setSidePanelSheetOpen,
    revealSidePanel,
    hideSidePanel,
    setSidePanelWidth,
    shownSidePanelWidth,
    purgeSidePanel,
    loadSidePanels,
  };
}

// ── Tab state schemas ───────────────────────────────────────────────────────────────────────────

export interface TabStateSpec<S> {
  /** The stored JSON as `S`, or null/undefined when it is not one (an older shape, a corrupt save). */
  parse: (raw: unknown) => S | null | undefined;
  /** The state of a tab with none stored, or with one `parse` refused. */
  fallback: S;
}

/** A typed view of tabs' state for one kind (a schema and a default). */
export interface TabStateBag<S> {
  /** The tab's state (reactive): the stored value when `parse` accepts it, else `fallback`. */
  get(scope: SidePanelScope, tabId: string): S;
  /** Stores `next` (it must survive JSON: plain objects, arrays, strings, numbers, booleans, null). */
  set(scope: SidePanelScope, tabId: string, next: S): void;
  /** Stores `update(current)`. */
  update(scope: SidePanelScope, tabId: string, update: (current: S) => S): void;
  /** Forgets it: `get` gives `fallback` again. */
  reset(scope: SidePanelScope, tabId: string): void;
}

/**
 * Defines a kind's tab state:
 * `const filesState = defineTabState({ parse: parseFilesState, fallback: DEFAULT_FILES_STATE })`,
 * then `filesState.get(scope, tabId)` in the tab and `filesState.set(scope, tabId, next)` on a change.
 */
export function defineTabState<S>(spec: TabStateSpec<S>): TabStateBag<S> {
  const read = (scope: SidePanelScope, tabId: string): S => {
    const raw = sidePanelTabState(scope, tabId);
    if (raw === undefined) return spec.fallback;
    let parsed: S | null | undefined;
    try {
      parsed = spec.parse(raw);
    } catch {
      parsed = undefined;
    }
    return parsed === null || parsed === undefined ? spec.fallback : parsed;
  };
  return {
    get: read,
    set: (scope, tabId, next) => setSidePanelTabState(scope, tabId, next as unknown as JsonValue),
    update: (scope, tabId, update) =>
      setSidePanelTabState(scope, tabId, update(untracked(() => read(scope, tabId))) as unknown as JsonValue),
    reset: (scope, tabId) => setSidePanelTabState(scope, tabId, undefined),
  };
}

// ── Persistence parsing ─────────────────────────────────────────────────────────────────────────

/** A folder's saved panel, or null when it is malformed (storage.ts's PersistedPanelSchema). */
function parsePanel(value: unknown): FolderSidePanel | null {
  if (
    !isRecord(value) ||
    !Array.isArray(value.tabs) ||
    !value.tabs.every(isRecord) ||
    typeof value.activeTabId !== "string" ||
    (value.previewTabId !== null && typeof value.previewTabId !== "string") ||
    typeof value.open !== "boolean" ||
    (value.fixedTabStates !== undefined && !isRecord(value.fixedTabStates))
  )
    return null;
  const tabs: PanelTab[] = [];
  // An old build saved Git as a closable `changes` tab. It is a fixed tab now: drop the saved tab
  // so the panel does not hold two Git tabs, and keep it selected through the fixed id.
  let migratedActive = value.activeTabId;
  for (const t of value.tabs) {
    if (
      isRecord(t) &&
      typeof t.id === "string" &&
      isRecord(t.target) &&
      typeof t.target.kind === "string"
    ) {
      const fixed = fixedTabIdFor(t.target as PanelTarget);
      if (fixed) {
        if (t.id === value.activeTabId) migratedActive = fixed;
        continue;
      }
      const tab: PanelTab = { id: t.id, target: t.target as PanelTarget };
      if (t.state !== undefined) tab.state = t.state as JsonValue;
      tabs.push(tab);
    }
  }
  const ids = new Set(tabs.map((t) => t.id));
  return {
    tabs,
    activeTabId: isFixedTabId(migratedActive) || ids.has(migratedActive) ? migratedActive : FILES_TAB_ID,
    previewTabId: value.previewTabId !== null && ids.has(value.previewTabId) ? value.previewTabId : null,
    open: value.open,
    ...(fixedTabStatesOf(value.fixedTabStates) ?? {}),
  };
}

function fixedTabStatesOf(value: unknown): { fixedTabStates: FixedTabStates } | null {
  if (!isRecord(value)) return null;
  const states: FixedTabStates = {};
  if (value.files !== undefined) states.files = value.files as JsonValue;
  return Object.keys(states).length ? { fixedTabStates: states } : null;
}

/**
 * The saved record: every folder's panel and the width.
 * Null when any part is malformed, one folder's panel included: then no panel is read at all.
 */
function parseSavedPanels(saved: unknown): { panels: Record<string, FolderSidePanel>; width: number } | null {
  if (!isRecord(saved) || typeof saved.width !== "number" || !Number.isFinite(saved.width) || !isRecord(saved.panels)) return null;
  const panels: Record<string, FolderSidePanel> = {};
  for (const [key, value] of Object.entries(saved.panels)) {
    const panel = parsePanel(value);
    if (!panel) return null;
    panels[key] = panel;
  }
  return { panels, width: Math.max(SIDE_PANEL_MIN_WIDTH, Math.round(saved.width)) };
}

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

// ── The store (module functions) ────────────────────────────────────────────────────────────────

const store = createSidePanelStore();

/** A folder's panel, reactive. */
export function sidePanel(scope: SidePanelScope): FolderSidePanel {
  return store.sidePanel(scope);
}

/** The folder's focus (reactive). */
export function sidePanelFocus(scope: SidePanelScope): SidePanelFocus {
  return store.sidePanelFocus(scope);
}

/** Moves the folder's focus (`setFocus`). */
export function setSidePanelFocus(scope: SidePanelScope, focus: SidePanelFocus): void {
  store.setSidePanelFocus(scope, focus);
}

/** Shows `target`'s folder side panel. Returns the tab id. */
export function openInSidePanel(input: OpenInSidePanelInput): string {
  return store.openInSidePanel(input);
}

/** Adds a tab for each target no tab shows yet. Returns each tab id. */
export function addSidePanelTabs(scope: SidePanelScope, targets: readonly PanelTarget[]): string[] {
  return store.addSidePanelTabs(scope, targets);
}

/** A tab's own state (reactive). */
export function sidePanelTabState(scope: SidePanelScope, tabId: string): JsonValue | undefined {
  return store.sidePanelTabState(scope, tabId);
}

/** Stores a tab's own state, saved with the panel. */
export function setSidePanelTabState(scope: SidePanelScope, tabId: string, tabState: JsonValue | undefined): void {
  store.setSidePanelTabState(scope, tabId, tabState);
}

export function selectSidePanelTab(scope: SidePanelScope, tabId: string): void {
  store.selectSidePanelTab(scope, tabId);
}

/**
 * Removes closable tabs at once; an active one hands over to its neighbour.
 * For a user's close (button, ⌘W) use `requestCloseSidePanelTab`, which runs the kind's
 * `beforeClose` first.
 */
export function closeSidePanelTabs(scope: SidePanelScope, tabIds: readonly string[]): void {
  store.closeSidePanelTabs(scope, tabIds);
}

/** Moves the selection `delta` tabs along, wrapping around. */
export function selectRelativeSidePanelTab(scope: SidePanelScope, delta: number): void {
  store.selectRelativeSidePanelTab(scope, delta);
}

/** The fixed tabs shown in the scope's panel, reactive (Work is shown while its session has content). */
export function fixedTabsShown(scope: SidePanelScope): ReadonlySet<string> {
  return store.fixedTabsShown(scope);
}

/** Shows or hides a fixed tab in the scope's panel (Work: gone while selected selects Files). */
export function setFixedTabShown(scope: SidePanelScope, tabId: string, shown: boolean): void {
  store.setFixedTabShown(scope, tabId, shown);
}

/** The file the scope's active tab shows (reactive), else null. */
export function activeSidePanelFile(scope: SidePanelScope): { path: string; lineStart?: number; lineEnd?: number } | null {
  return store.activeSidePanelFile(scope);
}

/** The column is open (wide layouts; a sheet's visibility is `sidePanelSheetOpen`). Persisted. */
export function setSidePanelOpen(scope: SidePanelScope, open: boolean): void {
  store.setSidePanelOpen(scope, open);
}

export function toggleSidePanel(scope: SidePanelScope): void {
  store.toggleSidePanel(scope);
}

/** The folder's sheet is up (reactive). */
export function sidePanelSheetOpen(scope: SidePanelScope): boolean {
  return store.sidePanelSheetOpen(scope);
}

export function setSidePanelSheetOpen(scope: SidePanelScope, open: boolean): void {
  store.setSidePanelSheetOpen(scope, open);
}

/** Shows the folder's panel the way it presents now. */
export function revealSidePanel(scope: SidePanelScope): void {
  store.revealSidePanel(scope);
}

/** Hides the folder's panel: the column or the sheet; the chat takes the focus. */
export function hideSidePanel(scope: SidePanelScope, presentation: SidePanelPresentation = untracked(sidePanelPresentation)): void {
  store.hideSidePanel(scope, presentation);
}

/** Sets the one column width (clamped to the minimum). */
export function setSidePanelWidth(width: number): void {
  store.setSidePanelWidth(width);
}

/** The width the column shows at inside a main column of `folderWidth`. */
export function shownSidePanelWidth(folderWidth: number): number {
  return store.shownSidePanelWidth(folderWidth);
}

/** Forgets a session's or folder's panel (archived). */
export function purgeSidePanel(scope: SidePanelScope): void {
  store.purgeSidePanel(scope);
}

/** Reads the saved panels and width. Idempotent. */
export async function loadSidePanels(): Promise<void> {
  return store.loadSidePanels();
}
