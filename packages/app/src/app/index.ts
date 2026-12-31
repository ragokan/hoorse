// src/app: the shell. See README.md for the API and how features plug in.
// Root and window
export { openRoute, HoorseApp, openBoardRoute, openSessionTarget } from "./root";
export {
  appActive,
  appActivelyVisible,
  appLifecycle,
  appVisible,
  focusedAppWindow,
} from "./window/activity";
export {
  appDataActive,
  pollWhileAppDataActive,
  retainWhileAppDataActive,
  whileAppDataActive,
} from "./window/data-demand";
export { appVersion, MIN_DAEMON_VERSION } from "./app-info";
// Saving a host's file on this device: the save dialog on the Mac, the share sheet on phones.
export {
  canDownloadFiles,
  configureDownloads,
  downloadFile,
  MAX_DOWNLOAD_BYTES,
} from "./downloads";

// Quitting
export { onQuitRequest } from "./lifecycle/quit";
// Soft reload (Cmd+R): flush, rebuild the Core and remount (lifecycle/reload.ts).
export { createCoreReloader, registerReloadFlush } from "./lifecycle/reload";

// Session actions
export {
  actionErrorMessage,
  clearSessionActionError,
  failSessionAction,
  runSessionAction,
  sessionActionState,
  useSessionActionErrors,
  type SessionRef,
} from "./session-actions";

// Cross-feature commands
export {
  addFileToChat,
  addToChatCommand,
  canAddToChat,
  chatSessionForScope,
  revealInFilesCommand,
  revealInFilesTab,
  type AddToChatRequest,
} from "./feature-commands";
export { sidebarOwnsTopLeft, topLeftObstruction } from "./window/chrome";
export { windowless } from "./window/windowless";
export * from "./constants";

// Hosts
export {
  configureFolderOpen,
  configureHosts,
  formatConnectionStatus,
  hostIdForServerId,
  shellHosts,
  type HostConnectionStatus,
  type ShellHosts,
} from "./hosts";

// Layout
export {
  panelState,
  setFocusMode,
  setSidebarOpen,
  sidebarDocked,
  sidebarWidth,
  toggleSidebar,
  viewportWidth,
} from "./layout/panel-state";
export { panesShown } from "./layout/panes";
export { useRetainedPanelActive, useRetainedRead } from "./layout/retained-panel";
export {
  composerLaneToken,
  reportComposerLaneHeight,
  reportSidebarFooterHeight,
} from "./layout/bottom-clearance";
// The compact layout's drawer (mobile-panels/).
export {
  blockMobilePanelOpen,
  dismissMobileAgentList,
  holdMobileDrawerUntilShown,
  mobilePanel,
  registerHorizontalScrollOffset,
  unregisterHorizontalScrollOffset,
  releaseMobileDrawerHold,
  settledMobilePanel,
  showMobileAgent,
} from "./layout/mobile-panels";
// The sidebar's callouts (contexts/sidebar-callout-*): features show, the sidebar draws the active one.
export {
  activeSidebarCallout,
  dismissSidebarCallout,
  showSidebarCallout,
} from "./layout/sidebar-callouts";
export {
  SidebarSlot,
  SidePanelHeaderActionSlot,
  SidePanelTabRowSlot,
  OverlayLayer,
  registerOverlay,
  registerService,
  WorkspaceHeaderEditorSlot,
  WorkspaceHeaderLeadingSlot,
  SessionChatHeaderSlot,
  type SessionChatHeaderProps,
  ComposerDockSlot,
  ResultMarkSlot,
  UserMessageAuthorSlot,
} from "./layout/slots";

// Keyboard state
export { shortcutBadgesVisible } from "./input/modifiers";

// Overlay key ownership and focus regions
export { overlayOwnsKey, useOverlayKeys } from "./input/overlay-keys";
export { useBack } from "./input/modal-back";
export { createFocusRegion, FocusRegionView, type FocusRegion } from "./input/focus-region";

// Desktop file bridge
export {
  configureDesktopFileBridge,
  isLocalHost,
  openPathInDefaultApp,
  revealPathInFinder,
} from "./desktop/files";
export { folderPickerAvailable, pickFolder } from "./desktop/folder-picker";

// Headers
export {
  BackHeader,
  CompactHeader,
  SidebarCloseButton,
  FocusModeHeader,
  MenuHeader,
  PageLayout,
  ScreenHeader,
  ScreenTitle,
  SidebarMenuToggle,
} from "./headers";

// Navigation
export * from "./navigation/routes";
export {
  back,
  canGoBack,
  dismiss,
  dismissAll,
  dismissTo,
  stack,
  closeSettings,
  landingRoute,
  navigate,
  rememberLastRoute,
  resetNavigation,
  route,
  startupRestoredRoute,
  toggleSettings,
} from "./navigation/router";
// The last session selection: the session or new-session draft
// the user was last on, across launches and routes.
export { lastSessionSelection } from "./navigation/last-session-selection";
export { cancelPathLinks, openPathLink } from "./navigation/path-links";
export {
  configureDesktopEditors,
  FINDER_TARGET,
  hasDesktopOpenBridge,
  openDesktopTarget,
} from "./desktop/editors";
export { directoryEditorOpener, editorOpenHost, planEditorOpen } from "./headers/editor-plan";
export {
  PageShownWhile,
  registerScreen,
  useKeptScreen,
  usePageShown,
  type ScreenComponent,
  type ScreenProps,
} from "./navigation/screens";

// Actions
export {
  action,
  focusScope,
  focusScopeHold,
  registerAction,
  registerActions,
  runAction,
  setBackgroundCommandAvailable,
  setCommandCenterOpen,
  shortcutOf,
  type ActionAnchor,
  type ActionContext,
} from "./actions/registry";
export {
  actionMenuTitle,
  DEFAULT_ACTIONS,
  SHORTCUT_SECTIONS,
  type ShortcutSectionId,
} from "./actions/defaults";

// Side panel
export {
  addSidePanelTabs,
  closeSidePanelTabs,
  hideSidePanel,
  setSidePanelSheetOpen,
  FILES_TAB_ID,
  GIT_TAB_ID,
  isFixedTabId,
  openInSidePanel,
  orderedTabIds,
  scopeKey,
  selectSidePanelTab,
  sidePanel,
  type PanelTarget,
  type SidePanelScope,
} from "./panels/side-panel-store";
export { activeSidePanelFile, setSidePanelFocus, sidePanelFocus } from "./panels/side-panel-store";
export { paneFocused, usePaneFocus } from "./panels/pane-focus";
export { SidePanelToggle, sidePanelShowing } from "./panels/SidePanelToggle";
export {
  registerPanelTabKind,
  tabIcon,
  tabStatus,
  tabTitle,
  tabTooltip,
  tabUnread,
} from "./panels/tab-kinds";
export { requestCloseSidePanelTab } from "./panels/close";
export {
  openSessionInSidePanel,
  SESSION_TAB_KIND,
  type SessionTabTarget,
} from "./panels/session-tabs";
export {
  activeSidePanelScope,
  registerSidePanelScopeResolver,
  sidePanelPresentation,
  sidePanelSheetVisible,
  useSidePanelSuppressed,
} from "./panels/active";

// Settings
export * from "./settings/device-settings";
export {
  registerSettingsPage,
  settingsPage,
  settingsPages,
  type SettingsPage,
} from "./settings/pages";

// Host unreachable
export {
  hostConnection,
  hostLabel,
  manageHost,
  retryHost,
  WorkspaceUnreachable,
} from "./screens/workspace-unreachable";

// Screens
export { appVersionText } from "./screens/welcome";
// The platform contract for the Mac, iPad and Android (docs/mobile.md).
export {
  isAndroid,
  isCompact,
  isDesktop,
  isMacOS,
  isNative,
} from "./platform/form-factor";
export { safeInset, safeInsets } from "./platform/safe-area";
export {
  contentKeyboardShift,
  KeyboardFillView,
  KeyboardTranslateView,
  resolveKeyboardLift,
} from "./platform/keyboard-shift";
export { householdChrome, CODING_CHROME } from "./layout/household-chrome";
