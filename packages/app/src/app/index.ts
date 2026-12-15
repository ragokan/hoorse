// src/app: the shell. See README.md for the API and how features plug in.
// Root and window
export { openRoute, HoorseApp, ShellServices, startShell, openSessionDeepLink, openSessionTarget, type HoorseAppProps } from "./root";
export { AppWindow, MAIN_WINDOW_ID, mainWindowOpen, showMainWindow } from "./window/AppWindow";
export { ApplicationMenu, actionMenuItem, applicationMenuTemplate } from "./window/menu";
export {
  appActive,
  appActivelyVisible,
  appLifecycle,
  appVisible,
  focusedAppWindow,
  mainWindowFocused,
  useAppBackground,
  useAppForeground,
} from "./window/activity";
export { desktopWindows, windowless } from "./window/windowless";
export {
  appDataActive,
  pollWhileAppDataActive,
  retainWhileAppDataActive,
  whileAppDataActive,
  type DataDemandOptions,
  type DataRetainable,
  type PollOptions,
} from "./window/data-demand";
export {
  intersectWindowChromeCorners,
  ownsWindowChromeCorner,
  windowChromeCorners,
  WindowChromeRegion,
  type WindowChromeCorner,
  type WindowChromeCorners,
} from "./window/region";
export { appBuild, appVersion, isDevelopmentBuild, MIN_DAEMON_VERSION } from "./app-info";
// Saving a host's file on this device: ~/Downloads on the Mac, the share sheet on phones.
export {
  canDownloadFiles,
  configureDownloads,
  downloadFile,
  MAX_DOWNLOAD_BYTES,
  safeDownloadName,
  type DownloadRequest,
  type DownloadResult,
} from "./downloads";

// Quitting
export { onQuitRequest, QUIT_DEADLINE_MS, quitPhase, requestQuit, type QuitParticipant } from "./lifecycle/quit";
// Soft reload (Cmd+R): flush, rebuild the Core and remount (lifecycle/reload.ts).
export {
  configureAppReload,
  createCoreReloader,
  RELOAD_FLUSH_DEADLINE_MS,
  registerReloadFlush,
  reloadApp,
  reloadGeneration,
  type CoreReloader,
  type CoreReloaderDeps,
} from "./lifecycle/reload";

// Session actions
export {
  actionErrorMessage,
  clearSessionActionError,
  failSessionAction,
  runSessionAction,
  sessionActionState,
  useSessionActionErrors,
  type SessionActionState,
  type SessionRef,
} from "./session-actions";

// Cross-feature commands
export {
  ADD_TO_CHAT_COMMAND,
  addFileToChat,
  addToChatCommand,
  canAddToChat,
  chatSessionForScope,
  featureCommand,
  folderRelativePath,
  REVEAL_IN_FILES_COMMAND,
  revealInFilesCommand,
  revealInFilesTab,
  type AddToChatRequest,
  type ChatFileSelection,
  type FeatureCommand,
  type FeatureCommandHandler,
  type RevealInFilesRequest,
} from "./feature-commands";
export {
  contentOwnsTopLeft,
  hasTopLeftWindowControls,
  headerLeadingInset,
  isFullScreen,
  sidebarOwnsTopLeft,
  sidebarToggleOwner,
  topLeftObstruction,
  type CornerObstruction,
} from "./window/chrome";
export * from "./constants";

// Hosts
export {
  configureFolderOpen,
  configureHosts,
  folderOpenDeps,
  formatConnectionStatus,
  hostExists,
  hostIdForServerId,
  registryLoaded,
  shellHosts,
  type FolderOpenDeps,
  type HostConnectionState,
  type HostConnectionStatus,
  type ShellHosts,
} from "./hosts";
export { coreHosts } from "./core-hosts";

// Layout
export { AppShell } from "./layout/Shell";
export {
  chromeEnabled,
  DEFAULT_PANEL_STATE,
  focusModeActive,
  loadPanelState,
  panelState,
  setFocusMode,
  setSidebarOpen,
  setSidebarWidth,
  sidebarActive,
  sidebarDocked,
  sidebarEnabled,
  sidebarOpen,
  sidebarPresentation,
  sidebarWidth,
  toggleFocusMode,
  toggleSidebar,
  viewportWidth,
  type PanelState,
} from "./layout/panel-state";
export { RetainedPanelActivity, useRetainedPanelActive, useRetainedRead } from "./layout/retained-panel";
// The compact layout's drawer (mobile-panels/).
export {
  blockMobilePanelOpen,
  dismissMobileAgentList,
  DRAWER_HOLD_CAP_MS,
  holdMobileDrawerUntilShown,
  isMobileDrawerHeld,
  isMobilePanelActive,
  mobilePanel,
  mobilePanelMoving,
  mobilePanelOpenBlocked,
  registerHorizontalScrollOffset,
  unregisterHorizontalScrollOffset,
  horizontalScrolledRight,
  releaseMobileDrawerHold,
  settledMobilePanel,
  showMobileAgent,
  showMobileAgentList,
  toggleMobileAgentList,
  type DrawerHoldTarget,
  type MobilePanelSelection,
  type MobilePanelView,
} from "./layout/mobile-panels";
// The sidebar's callouts (contexts/sidebar-callout-*): features show, the sidebar draws the active one.
export {
  activeSidebarCallout,
  dismissSidebarCallout,
  showSidebarCallout,
  type SidebarCalloutAction,
  type SidebarCalloutEntry,
  type SidebarCalloutOptions,
} from "./layout/sidebar-callouts";
export {
  createSlot,
  OverlaySlot,
  SidebarSlot,
  SidePanelHeaderActionSlot,
  SidePanelTabRowSlot,
  OverlayLayer,
  registerOverlay,
  registerService,
  ServiceLayer,
  WorkspaceHeaderEditorSlot,
  WorkspaceHeaderLeadingSlot,
  SessionChatHeaderSlot,
  type SessionChatHeaderProps,
  UserMessageAuthorSlot,
  type Slot,
  type WorkspaceHeaderSlotProps,
} from "./layout/slots";

// Keyboard state
export {
  modifierKeys,
  modifierTrackingProps,
  NO_MODIFIER_KEYS,
  noteKeyEvent,
  noteModifiers,
  resetModifierKeys,
  SHORTCUT_BADGE_DELAY_MS,
  shortcutBadgesVisible,
  type ModifierKeys,
} from "./input/modifiers";

// Overlay key ownership and focus regions
export {
  claimOverlayKeys,
  modalOverlayOpen,
  OverlayFocusScope,
  overlayAllowsShortcut,
  overlayKeysClaimed,
  overlayOwnsKey,
  useOverlayKeys,
  type OverlayFocusScopeProps,
  type OverlayKeyClaim,
} from "./input/overlay-keys";
export { createFocusRegion, FocusRegionView, type FocusRegion, type FocusRegionViewProps } from "./input/focus-region";

// Desktop file bridge
export {
  configureDesktopFileBridge,
  DEFAULT_APP_DOCUMENT_EXTENSIONS,
  DesktopFileError,
  isLocalHost,
  NOT_OPENABLE_MESSAGE,
  openPathInDefaultApp,
  OTHER_HOST_MESSAGE,
  resolveDefaultAppDocument,
  resolveRealPathWithinHome,
  revealPathInFinder,
  type DesktopFileBridgeDeps,
  type HostFile,
} from "./desktop/files";
export {
  configureFolderPicker,
  FOLDER_PICKER_SCRIPT,
  folderPickerAvailable,
  pickFolder,
  type FolderPickerDeps,
  type PickFolderOptions,
} from "./desktop/folder-picker";

// Headers
export {
  BackHeader,
  CompactHeader,
  SidebarCloseButton,
  type CompactHeaderProps,
  FocusModeHeader,
  HeaderToggleButton,
  MenuHeader,
  PageLayout,
  ScreenHeader,
  ScreenTitle,
  SidebarMenuToggle,
  SidebarToggleButton,
  type BackHeaderProps,
  type HeaderToggleButtonProps,
  type MenuHeaderProps,
  type PageLayoutProps,
  type ScreenHeaderProps,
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
  history,
  isRestorableRoute,
  landingRoute,
  navigate,
  rememberLastRoute,
  resetNavigation,
  resolveStartupRoute,
  route,
  startNavigation,
  startupRestoredRoute,
  toggleSettings,
  type NavigateOptions,
} from "./navigation/router";
// The last session selection: the session or new-session draft
// the user was last on, across launches and routes.
export {
  createLastSessionSelectionStore,
  LAST_SESSION_SELECTION_STORAGE_KEY,
  lastSessionSelection,
  lastSessionSelectionHydrated,
  lastSessionSelectionStore,
  loadLastSessionSelection,
  parseLastSessionSelection,
  reconcileLastSessionSelection,
  rememberSelectionForRoute,
  selectionForRoute,
  type LastSessionCatalogEntry,
  type LastSessionSelection,
  type LastSessionSelectionHost,
  type LastSessionSelectionStorage,
  type LastSessionSelectionStore,
  type SessionSelectionRef,
} from "./navigation/last-session-selection";
export {
  cancelPathLinks,
  openPathLink,
  resolvePathLink,
  type PathLink,
  type PathLinkDestination,
} from "./navigation/path-links";
export { HOST_RETRY_ROUTE_KINDS, retryRouteHost } from "./navigation/host-retry";
export {
  configureDesktopEditors,
  FINDER_TARGET,
  hasDesktopOpenBridge,
  openDesktopTarget,
  type DesktopEditorId,
  type DesktopEditorRuntime,
  type OpenDesktopTargetInput,
} from "./desktop/editors";
export {
  directoryEditorOpener,
  editorOpenHost,
  planEditorOpen,
  resolveFolderFilePaths,
  sshHostForRoutes,
  type FolderFileLocation,
  type PlanEditorOpenInput,
  type ResolvedFolderFilePaths,
} from "./headers/editor-plan";
export { FolderEditorButtons, type FolderEditorButtonsProps } from "./headers/editor-buttons";
export { MainSlot, registerScreen, screenFor, useKeptScreen, usePageShown, type KeptScreen, type ScreenComponent, type ScreenProps } from "./navigation/screens";

// Actions
export {
  action,
  actions,
  ActionKeymap,
  commandCenterOpen,
  conditionHolds,
  focusScope,
  registerAction,
  registerActions,
  runAction,
  setBackgroundCommandAvailable,
  setCommandCenterOpen,
  setFocusScope,
  shortcutLabel,
  shortcutOf,
  type Action,
  type ActionAnchor,
  type ActionContext,
  type ActionSpec,
} from "./actions/registry";
export {
  actionMenuTitle,
  CHORD_TIMEOUT_MS,
  DEFAULT_ACTIONS,
  SHORTCUT_SECTIONS,
  type ActionDefaults,
  type FocusScope,
  type ShortcutCondition,
  type ShortcutSectionId,
} from "./actions/defaults";
export { canonicalKeystroke } from "./actions/keystroke";

// Side panel
export {
  addSidePanelTabs,
  defineTabState,
  setSidePanelTabState,
  sidePanelTabState,
  type FixedTabStates,
  type JsonValue,
  type TabStateBag,
  type TabStateSpec,
  closeSidePanelTabs,
  EMPTY_SIDE_PANEL,
  hideSidePanel,
  revealSidePanel,
  setSidePanelSheetOpen,
  sidePanelSheetOpen,
  FILES_TAB_ID,
  fixedTabIdFor,
  isFixedTabId,
  loadSidePanels,
  openInSidePanel,
  orderedTabIds,
  purgeSidePanel,
  scopeKey,
  selectRelativeSidePanelTab,
  selectSidePanelTab,
  setSidePanelOpen,
  setSidePanelWidth,
  shownSidePanelWidth,
  sidePanel,
  toggleSidePanel,
  type FolderSidePanel,
  type OpenInSidePanelInput,
  type PanelTab,
  type PanelTarget,
  type SidePanelScope,
} from "./panels/side-panel-store";
export {
  activeSidePanelFile,
  setSidePanelFocus,
  sidePanelFocus,
  type SidePanelFocus,
} from "./panels/side-panel-store";
export {
  PaneFocusArea,
  paneFocused,
  paneInteractive,
  usePaneFocus,
  type PaneFocus,
  type PaneFocusAreaProps,
  type WorkspacePane,
} from "./panels/pane-focus";
export { SidePanelToggle, sidePanelShowing, type SidePanelToggleProps } from "./panels/SidePanelToggle";
export {
  panelTabKind,
  registerPanelTabKind,
  resourceKeyOf,
  tabIcon,
  tabStatus,
  tabTitle,
  tabTooltip,
  tabUnread,
  type PanelTabKind,
  type PanelTabProps,
} from "./panels/tab-kinds";
export { requestCloseSidePanelTab } from "./panels/close";
export {
  openSessionInSidePanel,
  SESSION_TAB_KIND,
  type OpenSessionInSidePanelInput,
  type SessionTabTarget,
} from "./panels/session-tabs";
export {
  activeSidePanelScope,
  isSidePanelShowing,
  registerSidePanelScopeResolver,
  sidePanelColumnVisible,
  sidePanelPresentation,
  sidePanelSheetVisible,
  sidePanelSuppressed,
  useSidePanelSuppressed,
  type SidePanelPresentation,
  type SidePanelScopeResolver,
} from "./panels/active";

// Settings
export * from "./settings/device-settings";
export {
  allSettingsPages,
  DEFAULT_DEVICE_PAGES,
  DEFAULT_HOST_PAGES,
  registerSettingsPage,
  settingsPage,
  settingsPages,
  type SettingsPage,
  type SettingsPageProps,
  type SettingsPageScope,
} from "./settings/pages";

// Host unreachable
export {
  hostConnection,
  hostLabel,
  HostUnreachable,
  hostUnreachable,
  manageHost,
  retryHost,
  WorkspaceUnreachable,
  type WorkspaceUnreachableProps,
} from "./screens/workspace-unreachable";

// Screens
export { PlaceholderScreen, StartupSplashScreen } from "./screens/placeholders";
export { WelcomeScreen, appVersionText } from "./screens/welcome";
export { STORAGE_KEYS } from "./storage";
// The platform contract for the Mac, iPad and Android (docs/mobile.md).
export {
  BREAKPOINTS,
  breakpoint,
  isAndroid,
  isCompact,
  isDesktop,
  isMacOS,
  isIOS,
  isNative,
  MD_BREAKPOINT,
  touchPrimaryPointer,
  type Breakpoint,
} from "./platform/form-factor";
export { safeInset, safeInsets, type SafeEdge } from "./platform/safe-area";
export { holdLaunch, launchEnded, LAUNCH_CAP_MS } from "./platform/launch";
export {
  contentKeyboardShift,
  DEFAULT_IOS_KEYBOARD_INSET_MIN_HEIGHT,
  keyboardAnchor,
  KeyboardContainerInsetScope,
  KeyboardFillView,
  keyboardShift,
  KeyboardTranslateView,
  keyboardWindowInset,
  resolveContentKeyboardShift,
  resolveKeyboardLift,
  resolveKeyboardShift,
  type KeyboardFillViewProps,
  type KeyboardTranslateViewProps,
  type KeyboardTranslation,
} from "./platform/keyboard-shift";
export {
  desktopDivisionLayout,
  resolveDesktopDivisionLayout,
  windowLayout,
  WindowLayoutDivisionGap,
  type DesktopDivisionLayout,
  type WindowLayout,
} from "./platform/window-layout";
export { householdChrome, CODING_CHROME, type HouseholdChrome } from "./layout/household-chrome";
