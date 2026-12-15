// Pane focus: which pane of a folder's workspace has the user, the chat (the main column) or the
// side panel, so a pane's own keys (⌘F) go to that pane. A pane is interactive while its folder is
// the focused one and the pane has the folder's focus.
// - A press or the keyboard focus inside a `PaneFocusArea` gives its pane the folder's focus. The
//   shell wraps the main column (chat) and the side panel's body (panel); the tab rail is outside.
// - A press on a control counts too: NSH's touch events name no element to test
//   against an exempt selector (buttons, links, tabs). A control's own press comes after
//   the touch, so one that moves the focus (Add to chat, opening a side chat) still decides.
// - The chat takes the focus when the column stops showing (hidden, focus mode, too narrow), when
//   the selected tab closes and on Add to chat; a tab kind with `focusOnOpen` (a side chat) gives
//   the panel the focus as it opens. A column hidden while the panel had the focus takes it back when
//   it shows again, and a keyboard left inside the hidden column moves to the composer.
import { context, effect, signal, untracked, View, type JSX, type StyleProp, type ViewStyle } from "nsh";
import { runAction } from "../actions/registry";
import { activeSidePanelScope, sidePanelColumnVisible, sidePanelColumnWanted, sidePanelSheetVisible } from "./active";
import { scopeKey, setSidePanelFocus, sidePanel, sidePanelFocus, type SidePanelFocus, type SidePanelScope } from "./side-panel-store";

export type WorkspacePane = SidePanelFocus;

function onScreen(scope: SidePanelScope): boolean {
  const active = activeSidePanelScope();
  return active !== null && scopeKey(active) === scopeKey(scope);
}

/**
 * isPaneFocused (reactive): the folder's focus is on `pane` (in the panel, on tab `tabId` when
 * given). Without a folder the main column is the only pane.
 */
export function paneFocused(scope: SidePanelScope | null, pane: WorkspacePane, tabId?: string): boolean {
  if (!scope) return pane === "chat";
  if (sidePanelFocus(scope) !== pane) return false;
  return pane === "chat" || tabId === undefined || sidePanel(scope).activeTabId === tabId;
}

/**
 * isInteractive (reactive): `pane` gets the folder's keys now. Its folder is the one on screen, and:
 * - the chat: it has the focus, or the side panel column isn't showing;
 * - the panel: the column shows, it has the focus and `tabId` (when given) is the selected tab.
 * Without a folder, the main column always does.
 */
export function paneInteractive(scope: SidePanelScope | null, pane: WorkspacePane, tabId?: string): boolean {
  if (!scope) return pane === "chat" && activeSidePanelScope() === null;
  if (!onScreen(scope)) return false;
  const column = sidePanelColumnVisible();
  if (pane === "chat") return !column || sidePanelFocus(scope) === "chat";
  return column && paneFocused(scope, "panel", tabId);
}

/** What content reads about the pane it is in (`usePaneFocus`). */
export interface PaneFocus {
  /** The pane; null outside the workspace's panes (a dev entry, a dialog). */
  readonly pane: WorkspacePane | null;
  /** isPaneFocused (reactive). */
  focused(): boolean;
  /** isInteractive (reactive): bind the pane's own keys (⌘F, ⌘G) while it holds. */
  interactive(): boolean;
  /** focusPane: gives this pane its folder's focus. */
  focus(): void;
}

const OUTSIDE: PaneFocus = { pane: null, focused: () => true, interactive: () => true, focus: () => {} };

const PaneFocusContext = context<PaneFocus>(OUTSIDE);

/**
 * The pane the calling component is in (read it in the component body). Outside every pane it is
 * always interactive, so content behaves as before.
 *
 *   const pane = usePaneFocus();
 *   effect(() => { if (pane.interactive()) cleanup(keymap.bind("mod+f", openFind, { when: "always", overFocused: true })); });
 */
export function usePaneFocus(): PaneFocus {
  return PaneFocusContext();
}

export interface PaneFocusAreaProps {
  /** The folder (reactive); null: the main column on a route without one. */
  scope: SidePanelScope | null;
  pane: WorkspacePane;
  /** In the panel: the tab it shows (reactive). */
  tabId?: string;
  class?: string;
  /** Reactive. A retained hidden tab body hides with it (display: "none"). */
  style?: StyleProp<ViewStyle>;
  /**
   * The area is the side panel's sheet content, which covers the chat (side-panel/panel.tsx `coversChat`): its
   * selected tab counts as the focused pane while the sheet is up, whichever pane last took the folder's focus
   * (nothing behind the sheet can be used), so the tab's keys (a Side chat's composer shortcuts) reach it.
   */
  coversChat?: boolean;
  testID?: string;
  children?: JSX.Element;
}

/**
 * The main column's page: its content keeps the pane's keys while the page shows. A page covered by another (Settings
 * over a session) is not interactive, so ⌘F, ⌘G and the composer's keys stand down until it shows again, as they did
 * while the page was unmade.
 */
export function PaneFocusGate(props: { shown: () => boolean; children?: JSX.Element }): JSX.Element {
  const outer = usePaneFocus();
  const value: PaneFocus = {
    pane: outer.pane,
    focused: () => props.shown() && outer.focused(),
    interactive: () => props.shown() && outer.interactive(),
    focus: () => outer.focus(),
  };
  return <PaneFocusContext.Provider value={value}>{props.children}</PaneFocusContext.Provider>;
}

/** FocusArea: a press or the keyboard focus inside gives `pane` the folder's focus, and `usePaneFocus` below reads it. */
export function PaneFocusArea(props: PaneFocusAreaProps): JSX.Element {
  const pane = props.pane;
  const take = () => {
    const scope = props.scope;
    if (scope) setSidePanelFocus(scope, pane);
  };
  /** coversChat: the sheet is up over the chat and this is the selected tab of the folder on screen. */
  const coveringChat = () => {
    const scope = props.scope;
    if (!props.coversChat || !scope || !onScreen(scope) || !sidePanelSheetVisible()) return false;
    return props.tabId === undefined || sidePanel(scope).activeTabId === props.tabId;
  };
  /** The sheet is up over this chat's folder: nothing behind it takes keys, so the chat is not the focused pane. */
  const sheetOverChat = () => {
    const scope = props.scope;
    return pane === "chat" && scope !== null && onScreen(scope) && sidePanelSheetVisible();
  };
  const value: PaneFocus = {
    pane,
    focused: () => (sheetOverChat() ? false : paneFocused(props.scope, pane, props.tabId) || coveringChat()),
    interactive: () => paneInteractive(props.scope, pane, props.tabId),
    focus: take,
  };
  const focusIn = () => {
    if (pane === "panel") keyboardInPanel.set(true);
    take();
  };
  const focusOut = pane === "panel" ? () => keyboardInPanel.set(false) : undefined;
  return (
    <PaneFocusContext.Provider value={value}>
      <View class={props.class} style={props.style} testID={props.testID} onTouchStartCapture={take} onFocusIn={focusIn} onFocusOut={focusOut}>
        {props.children}
      </View>
    </PaneFocusContext.Provider>
  );
}

/**
 * The keyboard focus is inside the side panel's body (its `PaneFocusArea`). NSH names no focused view,
 * so the area's focus events track it.
 */
const keyboardInPanel = signal(false);

/**
 * The column's hide and show handoff (side-panel/layout.tsx), which the shell's side panel column
 * calls:
 * - Whatever hides the column (a shortcut, its button, closing its tab, focus mode, a narrow window),
 *   the chat takes the folder's focus (open.ts hideSidePanel). A keyboard left inside the column
 *   moves to the composer (`message-input.focus`), so the next key doesn't reach the hidden tab.
 * - A column hidden while the panel had the focus takes it back when it shows again.
 * - A screen's suppression (a loading state) hides the column without moving the focus.
 */
export function followSidePanelColumn(): void {
  let lastKey: string | null = null;
  let wasShowing = false;
  /** The pane focus while the column last showed: a hide sets the chat before this runs. */
  let focusWhileShowing: SidePanelFocus = "chat";
  const hiddenWithPanelFocus = new Set<string>();
  effect(() => {
    const scope = activeSidePanelScope();
    const showing = sidePanelColumnWanted();
    const focus = scope ? sidePanelFocus(scope) : "chat";
    untracked(() => {
      const key = scope ? scopeKey(scope) : null;
      const sameFolder = key === lastKey;
      const was = sameFolder && wasShowing;
      lastKey = key;
      wasShowing = showing;
      if (showing) {
        if (!was && key && scope && hiddenWithPanelFocus.delete(key)) {
          setSidePanelFocus(scope, "panel");
          focusWhileShowing = "panel";
        } else focusWhileShowing = focus;
        return;
      }
      if (!scope || !key) return;
      if (was && focusWhileShowing === "panel") hiddenWithPanelFocus.add(key);
      focusWhileShowing = "chat";
      setSidePanelFocus(scope, "chat");
      if (was && keyboardInPanel()) {
        keyboardInPanel.set(false);
        runAction("message-input.focus", { source: "api" });
      }
    });
  });
}