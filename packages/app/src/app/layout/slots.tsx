// Content slots: places in the shell that features fill. A slot shows the newest registered
// component, else its fallback (`OverlaySlot` shows every registration). Registering returns a
// function that removes the registration.
import { signal, untracked, View, type JSX } from "nsh";
import type { HostStore, SessionInfo } from "../../core";
import type { SidePanelScope } from "../panels/side-panel-store";
import { OverlayFocusScope } from "../input/overlay-keys";

export interface Slot<P extends object> {
  readonly name: string;
  /** Fills the slot; returns a remover (the previous registration shows again). */
  register(component: (props: P) => JSX.Element): () => void;
  /** The component showing (reactive), or null for the fallback. */
  current(): ((props: P) => JSX.Element) | null;
  /** Renders the slot. */
  Outlet(props: P): JSX.Element;
}

/** A reactive list of registrations: `register` appends one and returns the function that removes it. */
function createRegistry<C>() {
  const list = signal<{ token: number; component: C }[]>([]);
  let nextToken = 1;
  const register = (component: C): (() => void) => {
    const token = nextToken++;
    list.set([...untracked(list), { token, component }]);
    return () => list.set(untracked(list).filter((e) => e.token !== token));
  };
  return { list, register };
}

/** The newest registration's component, or null. */
function newest<C>(list: readonly { component: C }[]): C | null {
  return list.length ? list[list.length - 1]!.component : null;
}

export function createSlot<P extends object = Record<string, never>>(
  name: string,
  fallback?: (props: P) => JSX.Element,
): Slot<P> {
  const { list, register } = createRegistry<(props: P) => JSX.Element>();
  return {
    name,
    current: () => newest(list()),
    register,
    // One keyed row per registration: the component runs once while it shows, and a signal read by its
    // lazy children (a provider's, a fragment's) updates them where they are. A plain `{render()}`
    // expression would make the whole component again on each such change, dropping its state.
    Outlet(props: P) {
      const shown = () => {
        const top = list()[list().length - 1];
        if (top) return [top];
        return fallback ? [{ token: 0, component: fallback }] : [];
      };
      return (
        <Each of={shown()} key={(entry) => String(entry.token)}>
          {(entry) => untracked(() => entry().component(props))}
        </Each>
      );
    },
  };
}

/** The sidebar column's content, below its chrome row (the sidebar feature). */
export const SidebarSlot = createSlot("sidebar");
/** The side panel column's tab row (the side panel feature; a plain tab list until then). */
export const SidePanelTabRowSlot = createSlot<{ scope: import("../panels/side-panel-store").SidePanelScope }>(
  "side-panel-tab-row",
);
/** The control at the right of the side panel's tab rail (`headerAction`, a new-tab menu). */
export const SidePanelHeaderActionSlot = createSlot<{ scope: import("../panels/side-panel-store").SidePanelScope }>(
  "side-panel-header-action",
);
/** What a session or folder header passes its editor slot. */
export interface WorkspaceHeaderSlotProps {
  /** The folder the header is for: the side panel's scope. */
  scope: import("../panels/side-panel-store").SidePanelScope;
  /** The session on screen; null on the folder screen. */
  session: { hostId: string; sessionId: string } | null;
}
/**
 * The header's editor button (FolderEditorButtons: Open in Zed): left of the panel
 * actions on the session and folder headers. `activeSidePanelFile(scope)` is the file it opens at.
 */
export const WorkspaceHeaderEditorSlot = createSlot<WorkspaceHeaderSlotProps>("workspace-header-editor");
/** What the session screen passes its chat header: the session on screen and its folder (features/session/header.tsx). */
export interface SessionChatHeaderProps {
  host: HostStore;
  hostId: string;
  sessionId: string;
  info: () => SessionInfo | undefined;
  scope: () => SidePanelScope | null;
  loading: () => boolean;
}
/** The session header a household chat shows instead of the workspace header (Trustme's agent chat header); empty in Hoorse. */
export const SessionChatHeaderSlot = createSlot<SessionChatHeaderProps>("session-chat-header");
/** Before the workspace header's title: Trustme's agent icon (empty in Hoorse). */
export const WorkspaceHeaderLeadingSlot = createSlot<{
  hostId: string;
  directory?: string;
  scope: import("../panels/side-panel-store").SidePanelScope | null;
}>("workspace-header-leading");
/** What the session screen passes the slot above its composer. */
export interface ComposerDockSlotProps {
  hostId: string;
  sessionId: string;
  /** The session's folder, once it is known. */
  directory: string | undefined;
}
/** In the notices above the composer: Trustme's schedule chip (empty in Hoorse). */
export const ComposerDockSlot = createSlot<ComposerDockSlotProps>("composer-dock");
/** Above a user message's bubble: Trustme's author line, from `metadata.trustme.author` (empty in Hoorse). */
export const UserMessageAuthorSlot = createSlot<{ metadata?: Record<string, unknown> }>("user-message-author");

// ── OverlaySlot ─────────────────────────────────────────────────────────────────────────────────

const slotOverlays = createRegistry<(props: Record<string, never>) => JSX.Element>();

/**
 * App-wide overlays rendered above the shell (dialogs, the Command Center, toasts). Every
 * registration renders, in registration order, below `registerOverlay`'s; `current()` is the newest.
 * Each holds Escape while the keyboard focus is inside it (`OverlayFocusScope`).
 */
export const OverlaySlot: Slot<Record<string, never>> = {
  name: "overlay",
  register: slotOverlays.register,
  current: () => newest(slotOverlays.list()),
  Outlet() {
    return (
      <Each of={slotOverlays.list()} key={(entry) => entry.token}>
        {(entry) => <OverlayFocusScope>{untracked(() => entry().component({}))}</OverlayFocusScope>}
      </Each>
    );
  },
};

// ── Overlay layer ───────────────────────────────────────────────────────────────────────────────

const overlays = createRegistry<() => JSX.Element>();

/**
 * Adds an app-wide overlay that renders alongside every other one: surfaces that must stay reachable
 * while the sidebar is hidden (the host picker), background services that host dialogs. Each
 * renders once, in registration order, above the columns and `OverlaySlot`, and holds Escape while
 * the keyboard focus is inside it (`OverlayFocusScope`). Returns a function that removes it.
 */
export const registerOverlay = overlays.register;

/**
 * Renders every `registerOverlay` registration (the shell mounts it once): in a window-sized box
 * that lets presses through, so a registration's plain views never push the columns.
 */
export function OverlayLayer(): JSX.Element {
  return (
    <View class="absolute inset-0" style={{ pointerEvents: "box-none" }} testID="overlay-layer">
      <Each of={overlays.list()} key={(entry) => entry.token}>
        {(entry) => <OverlayFocusScope>{untracked(() => entry().component())}</OverlayFocusScope>}
      </Each>
    </View>
  );
}

// ── Services ────────────────────────────────────────────────────────────────────────────────────

const services = createRegistry<() => JSX.Element>();

/**
 * Adds an app-wide service component: every registration renders, in order, at the app root inside
 * `CoreContext`, outside the windows, so it keeps running while the main window is closed
 * (notifications, the Dock badge, the local daemon's status listener). Its effects and `cleanup`s run there; views it
 * renders are not shown (no window holds them): a service that shows dialogs or popovers renders
 * them with `registerOverlay` (the main window) or its own `<Window>`. Call it from a feature's
 * register function. Returns a function that removes it.
 */
export const registerService = services.register;

/** Renders every `registerService` registration (HoorseApp mounts it once, at the root). */
export function ServiceLayer(): JSX.Element {
  return (
    <Each of={services.list()} key={(entry) => entry.token}>
      {(entry) => untracked(() => entry().component())}
    </Each>
  );
}
