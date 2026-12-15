// The actions the shell itself handles: the layout toggles (`_layout.tsx` toggleAgentList,
// side-panel/layout.tsx's handler), settings, the side panel tabs and Window › Bring All to Front.
// Features register the rest (session.*, command-center.*, message-input.*…) with registerAction.
import { registerActions } from "./registry";
import { isSettingsRoute } from "../navigation/routes";
import { closeSettings, route, toggleSettings } from "../navigation/router";
import { isCompact } from "../platform/form-factor";
import { focusModeActive, setSidebarOpen, sidebarDocked, toggleFocusMode, toggleSidebar } from "../layout/panel-state";
import { activeSidePanelScope, sidePanelColumnVisible, sidePanelSheetVisible } from "../panels/active";
import { requestCloseSidePanelTab } from "../panels/close";
import {
  hideSidePanel,
  isFixedTabId,
  openInSidePanel,
  revealSidePanel,
  selectRelativeSidePanelTab,
  setSidePanelFocus,
  sidePanel,
} from "../panels/side-panel-store";
import { sidePanelShowing } from "../panels/SidePanelToggle";
import { windows } from "nsh/desktop";
import { showMainWindow } from "../window/AppWindow";
import { reloadApp } from "../lifecycle/reload";

const hasScope = () => activeSidePanelScope() !== null;

/**
 * `sidebar.toggle.both` (toggleDesktopSidebarsWithCheckoutIntent): with either column showing, hide
 * both; with neither, show both.
 */
function toggleBoth() {
  const scope = activeSidePanelScope();
  const left = sidebarDocked();
  const right = scope ? sidePanelShowing(scope) : false;
  if (left || right) {
    if (left) setSidebarOpen(false);
    if (scope && right) hideSidePanel(scope);
  } else {
    toggleSidebar();
    if (scope) revealSidePanel(scope);
  }
}

export function registerShellActions(): () => void {
  return registerActions([
    { id: "sidebar.toggle.left", run: () => toggleSidebar() },
    {
      id: "sidebar.toggle.right",
      when: hasScope,
      run: () => {
        const scope = activeSidePanelScope();
        if (!scope) return;
        if (sidePanelShowing(scope)) hideSidePanel(scope);
        else revealSidePanel(scope);
      },
    },
    { id: "sidebar.toggle.both", run: toggleBoth },
    {
      id: "folder.focus.toggle",
      run: () => {
        // Entering focus mode hides a showing column: the chat takes the folder's focus (layout.tsx).
        const scope = activeSidePanelScope();
        if (scope && !focusModeActive() && sidePanelColumnVisible()) setSidePanelFocus(scope, "chat");
        toggleFocusMode();
      },
    },
    { id: "settings.toggle", run: () => toggleSettings() },
    // Escape closes Settings only wide (use-shortcuts.ts: `!compact && closeSettings(...)`);
    // compact leaves it to the stack's own Back.
    { id: "settings.close", when: () => isSettingsRoute(route()) && !isCompact(), run: () => closeSettings() },
    {
      id: "folder.tab.target.files",
      when: hasScope,
      run: () => {
        const scope = activeSidePanelScope();
        if (scope) openInSidePanel({ scope, target: { kind: "files" } });
      },
    },
    {
      // panel.tsx's handler (priority 120, in the column and the sheet alike): on the fixed
      // Files tab ⌘W hides the panel; on another tab it closes that tab.
      id: "folder.tab.close.current",
      when: () => {
        const scope = activeSidePanelScope();
        return !!scope && (sidePanelColumnVisible() || sidePanelSheetVisible());
      },
      run: () => {
        const scope = activeSidePanelScope();
        if (!scope) return;
        const activeTabId = sidePanel(scope).activeTabId;
        if (isFixedTabId(activeTabId)) hideSidePanel(scope);
        else void requestCloseSidePanelTab(scope, activeTabId);
      },
    },
    {
      id: "folder.tab.navigate.previous",
      when: hasScope,
      run: () => {
        const scope = activeSidePanelScope();
        if (!scope) return;
        selectRelativeSidePanelTab(scope, -1);
        revealSidePanel(scope);
      },
    },
    {
      id: "folder.tab.navigate.next",
      when: hasScope,
      run: () => {
        const scope = activeSidePanelScope();
        if (!scope) return;
        selectRelativeSidePanelTab(scope, 1);
        revealSidePanel(scope);
      },
    },
    {
      // Window › Bring All to Front (NSH has no such role): brings the window back
      // when it is closed (a way back besides the Dock) and shows every window that is not minimized
      // (`show()` would restore a minimized one, which AppKit's `arrangeInFront:` leaves in the Dock).
      id: "window.bringAllToFront",
      run: () => {
        showMainWindow();
        for (const win of windows()) if (!win.state()?.minimized) win.show();
      },
    },
    { id: "app.reload", run: () => void reloadApp() },
  ]);
}