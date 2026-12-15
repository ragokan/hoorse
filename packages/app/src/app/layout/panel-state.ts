// The shell's persisted layout state: the desktop half of app/src/stores/panel-store
// (agentListOpen, focusModeEnabled, sidebarWidth) and app/src/sidebar/layout.ts (when the sidebar
// shows). Stored under STORAGE_KEYS.panelState.
import { batch, signal, Storage } from "nsh";
import {
  DEFAULT_SIDEBAR_WIDTH,
  MAX_SIDEBAR_WIDTH,
  MIN_SIDEBAR_WIDTH,
  resolveDesktopSidebarWidth,
  WINDOW_DEFAULT_SIZE,
} from "../constants";
import { route } from "../navigation/router";
import { isFocusModeRoute, routeShowsAppChrome } from "../navigation/routes";
import { hostExists, registryLoaded } from "../hosts";
import { isRecord } from "@hoorse/protocol/guards";
import { readJson, STORAGE_KEYS, writeJson } from "../storage";
import { isCompact } from "../platform/form-factor";
import { mobilePanel, toggleMobileAgentList } from "./mobile-panels";

export interface PanelState {
  /** The sidebar is open (the user's toggle; routes may still hide it). */
  agentListOpen: boolean;
  /** Focus mode: session and folder routes hide the sidebar and the side panel. */
  focusModeEnabled: boolean;
  /** The width the user dragged the sidebar to. */
  sidebarWidth: number;
}

/**
 * The earlier default widths, by the marker the load finds: 320 before 0.9.1 (no marker), 288 in 0.9.1's betas to b11
 * ("1"). Every save of the panel state stores the width, dragged or not, so a stored earlier default is that default
 * rather than a drag, and reads as `DEFAULT_SIDEBAR_WIDTH` once.
 */
const PREVIOUS_DEFAULT_SIDEBAR_WIDTH: Record<string, number> = { none: 320, "1": 288 };

/** The storage key of the sidebar-width marker: a load that finds an older one maps that marker's default to today's once. */
export const SIDEBAR_WIDTH_MIGRATION_KEY = "@hoorse:app/panel-state-width";
export const SIDEBAR_WIDTH_MIGRATION_VERSION = "2";

export const DEFAULT_PANEL_STATE: PanelState = {
  agentListOpen: true,
  focusModeEnabled: false,
  sidebarWidth: DEFAULT_SIDEBAR_WIDTH,
};

/** The panel state and everything derived from it. */
export interface PanelStore {
  panelState(): PanelState;
  /** The content width, which the shell reports from layout (reactive). */
  viewportWidth(): number;
  setViewportWidth(width: number): void;
  /** The route shows the app chrome (sidebar and its toggle). */
  chromeEnabled(): boolean;
  /** Focus mode holds on this route (session and folder routes only), in the wide layout. */
  focusModeActive(): boolean;
  /** The sidebar may show on this route. */
  sidebarEnabled(): boolean;
  /** The sidebar is docked beside the main column right now (never in the compact layout). */
  sidebarDocked(): boolean;
  /** How the sidebar shows: over the session as a drawer, docked beside it, or not at all. */
  sidebarPresentation(): "overlay" | "dock" | "hidden";
  /** The sidebar is open as the layout shows it: the drawer, or the dock. */
  sidebarOpen(): boolean;
  /** The sidebar shows; it stays mounted while hidden. */
  sidebarActive(): boolean;
  /** The sidebar's width as shown, clamped to the window. */
  sidebarWidth(): number;
  setSidebarOpen(open: boolean): void;
  toggleSidebar(): void;
  setFocusMode(enabled: boolean): void;
  toggleFocusMode(): void;
  setSidebarWidth(width: number): void;
  /** Reads the saved layout. Idempotent. */
  load(): Promise<void>;
}

async function readSidebarWidthMarker(): Promise<string | null> {
  try {
    return await Storage.getItem(SIDEBAR_WIDTH_MIGRATION_KEY);
  } catch {
    return null;
  }
}

function createPanelStore(): PanelStore {
  const state = signal<PanelState>(DEFAULT_PANEL_STATE);
  const loadedFlag = signal(false);
  const viewport = signal<number>(WINDOW_DEFAULT_SIZE.width);

  function update(patch: Partial<PanelState>) {
    const next = { ...state(), ...patch };
    state.set(next);
    void writeJson(STORAGE_KEYS.panelState, next);
  }

  const panelState = (): PanelState => state();
  const viewportWidth = (): number => viewport();
  const setViewportWidth = (width: number): void => viewport.set(width);

  const chromeEnabled = (): boolean => registryLoaded() && routeShowsAppChrome(route(), hostExists);

  const focusModeActive = (): boolean =>
    !isCompact() && state().focusModeEnabled && isFocusModeRoute(route());

  const sidebarEnabled = (): boolean => chromeEnabled() && !focusModeActive();

  const sidebarDocked = (): boolean => !isCompact() && sidebarEnabled() && state().agentListOpen;

  const sidebarPresentation = (): "overlay" | "dock" | "hidden" => {
    if (!chromeEnabled()) return "hidden";
    if (isCompact()) return "overlay";
    return sidebarDocked() ? "dock" : "hidden";
  };

  const sidebarOpen = (): boolean => (isCompact() ? mobilePanel().target === "agent-list" : state().agentListOpen);

  const sidebarActive = (): boolean => sidebarEnabled() && (sidebarDocked() || sidebarOpen());

  const sidebarWidth = (): number =>
    resolveDesktopSidebarWidth({ requestedWidth: state().sidebarWidth, viewportWidth: viewport() });

  function setSidebarOpen(open: boolean): void {
    if (state().agentListOpen !== open) update({ agentListOpen: open });
  }

  function toggleSidebar(): void {
    if (isCompact()) {
      if (chromeEnabled()) toggleMobileAgentList();
      return;
    }
    if (!sidebarEnabled()) {
      update({ focusModeEnabled: false, agentListOpen: true });
      return;
    }
    setSidebarOpen(!state().agentListOpen);
  }

  function setFocusMode(enabled: boolean): void {
    if (state().focusModeEnabled !== enabled) update({ focusModeEnabled: enabled });
  }

  function toggleFocusMode(): void {
    setFocusMode(!state().focusModeEnabled);
  }

  function setSidebarWidth(width: number): void {
    const clamped = Math.max(MIN_SIDEBAR_WIDTH, Math.min(MAX_SIDEBAR_WIDTH, Math.round(width)));
    if (state().sidebarWidth !== clamped) update({ sidebarWidth: clamped });
  }

  async function load(): Promise<void> {
    if (loadedFlag()) return;
    const marker = await readSidebarWidthMarker();
    const saved = parsePanelState(await readJson(STORAGE_KEYS.panelState), marker);
    if (marker !== SIDEBAR_WIDTH_MIGRATION_VERSION) {
      try {
        await Storage.setItem(SIDEBAR_WIDTH_MIGRATION_KEY, SIDEBAR_WIDTH_MIGRATION_VERSION);
      } catch {
        // The next load migrates again.
      }
    }
    batch(() => {
      state.set(saved);
      loadedFlag.set(true);
    });
  }

  return {
    panelState,
    viewportWidth,
    setViewportWidth,
    chromeEnabled,
    focusModeActive,
    sidebarEnabled,
    sidebarDocked,
    sidebarPresentation,
    sidebarOpen,
    sidebarActive,
    sidebarWidth,
    setSidebarOpen,
    toggleSidebar,
    setFocusMode,
    toggleFocusMode,
    setSidebarWidth,
    load,
  };
}

export function parsePanelState(value: unknown, widthMarker: string | null): PanelState {
  if (!isRecord(value)) return DEFAULT_PANEL_STATE;
  const stored = typeof value.sidebarWidth === "number" && Number.isFinite(value.sidebarWidth) ? Math.round(value.sidebarWidth) : null;
  const width = stored === null || stored === PREVIOUS_DEFAULT_SIDEBAR_WIDTH[widthMarker ?? "none"]
    ? DEFAULT_SIDEBAR_WIDTH
    : Math.max(MIN_SIDEBAR_WIDTH, Math.min(MAX_SIDEBAR_WIDTH, stored));
  return {
    agentListOpen: typeof value.agentListOpen === "boolean" ? value.agentListOpen : DEFAULT_PANEL_STATE.agentListOpen,
    focusModeEnabled:
      typeof value.focusModeEnabled === "boolean" ? value.focusModeEnabled : DEFAULT_PANEL_STATE.focusModeEnabled,
    sidebarWidth: width,
  };
}

// ── The panel store (module functions) ──────────────────────────────────────────────────────────

const store = createPanelStore();

/** The panel state. */
export function panelState(): PanelState {
  return store.panelState();
}

/** The content width, which the shell reports from layout (reactive). */
export function viewportWidth(): number {
  return store.viewportWidth();
}

/** Reports the content width from layout. */
export function setViewportWidth(width: number): void {
  store.setViewportWidth(width);
}

/** The route shows the app chrome (sidebar and its toggle). */
export function chromeEnabled(): boolean {
  return store.chromeEnabled();
}

/** Focus mode holds on this route, in the wide layout. */
export function focusModeActive(): boolean {
  return store.focusModeActive();
}

/** The sidebar may show on this route. */
export function sidebarEnabled(): boolean {
  return store.sidebarEnabled();
}

/** The sidebar is docked beside the main column right now (never in the compact layout). */
export function sidebarDocked(): boolean {
  return store.sidebarDocked();
}

/** How the sidebar shows: over the session as a drawer, docked beside it, or not at all. */
export function sidebarPresentation(): "overlay" | "dock" | "hidden" {
  return store.sidebarPresentation();
}

/** The sidebar is open as the layout shows it. */
export function sidebarOpen(): boolean {
  return store.sidebarOpen();
}

/** The sidebar shows; it stays mounted while hidden. */
export function sidebarActive(): boolean {
  return store.sidebarActive();
}

/** The sidebar's width as shown, clamped to the window. */
export function sidebarWidth(): number {
  return store.sidebarWidth();
}

export function setSidebarOpen(open: boolean): void {
  store.setSidebarOpen(open);
}

/**
 * `sidebar.toggle.left` and the toggle buttons: where focus mode or the route hides the sidebar,
 * leave focus mode and open it; otherwise flip it.
 */
export function toggleSidebar(): void {
  store.toggleSidebar();
}

export function setFocusMode(enabled: boolean): void {
  store.setFocusMode(enabled);
}

export function toggleFocusMode(): void {
  store.toggleFocusMode();
}

export function setSidebarWidth(width: number): void {
  store.setSidebarWidth(width);
}

/** Reads the saved layout. Idempotent. */
export async function loadPanelState(): Promise<void> {
  return store.load();
}
