# src/app: the shell

The window, its three columns, routes, actions (keymap and menu), the side panel's tabs, the settings
pages and this device's settings. Features plug in through the registries below; they never edit
`src/app`. Import everything from `src/app` (the barrel, `index.ts`).

## Mounting

```tsx
// App.tsx
const core = createCore();
registerFeatures(core);            // src/features/index.ts
mount(() => (
  <HoorseApp core={core} />
));
```

`HoorseApp` provides the Core (`CoreContext`), starts the shell's services once (`startShell`: fallback
screens, the shell's actions, host wiring, saved stores, the startup route, deep links), sets the
application menu, binds the keymap, and renders the main window with `AppearanceProvider` around
`AppShell`. Its `children` render above the columns (dialogs a feature hosts), in the main window, so
they unmount while the window is closed.

Two layers render every registration (unlike a slot, which shows the newest):

| | Where | Use |
|---|---|---|
| `registerService(component)` | the app root, inside `CoreContext`, outside the windows (`ServiceLayer`) | services that keep running while the main window is closed: notifications, the Dock badge, the local daemon's status listener. Effects and `cleanup`s run; views they render are not shown. |
| `registerOverlay(component)` | the main window, above the columns (`OverlayLayer`) | dialogs and popovers a feature hosts app-wide (the host picker, add-host dialogs) |

Both return a remover; call them from a feature's register function.

`HoorseApp` reads its `core` prop once, so `core={createFixtureCore()}` makes one Core.

Test entries over fixtures: `src/app/testing/fixture-app.tsx` (`createFixtureCore()`: hosts `local` and
`buildbox`) and `src/app/testing/welcome-app.tsx` (no hosts: Welcome).

## Window

| | |
|---|---|
| `AppWindow` | `<Window id="main">` ("Hoorse nsh"), 1200×800, min 600×400, hidden title bar with the traffic lights at (20, 20): 16 in and down in the first pane, centred on its 44 pt header row (Trustme has no panes: (16, 16), `scripts/channel.mjs`), `restoreBounds` (placement kept across launches). nsh.json `window` says the same. |
| Closing | Closing the window leaves the app in the Dock (`application.quitMode: "platform"`). The Dock icon (`Application.on("reopen")`) and Window › Bring All to Front reopen it, and so do a session link, a notification click and a folder opened with the app. `showMainWindow()`, `mainWindowOpen()`. See [One window](#one-window). |
| Quitting | `onQuitRequest(participant)` below. |
| Without windows | In a browser (`--target web`) the content renders in the page instead: see [Screenshots without windows](#screenshots-without-windows). |
| Version | `appVersion()` (nsh.json `version`, or `nsh package --version`), `appBuild()`, `isDevelopmentBuild()`, `appVersionText()` (the version prefixed with `v`, in `screens/welcome.tsx`). |
| Menu | `ApplicationMenu` keeps `Menu.setApplicationMenu(applicationMenuTemplate())` current. App: About, Hide, Hide Others, Show All, Quit (NSH's macOS host adds Services above Hide). Edit: Undo, Redo, Cut, Copy, Paste, Select All. View: Reload, Toggle Full Screen. Window: Minimize, Zoom, Bring All to Front (the `window.bringAllToFront` action). `actionMenuItem(id, label?)` makes a menu item from an action (title, first single-stroke shortcut, enabled state). |
| Deep links | nsh.json `schemes: ["hoorse"]` (Hoorse Beta's is `hoorse-beta`, and `parseSessionDeepLink` takes either). `hoorse://h/<serverId>/s/<sessionID>` opens the session (`openSessionDeepLink(url)`, `parseSessionDeepLink`) in the window, brought back when it is closed (`openRoute`, which a notification click uses too). The serverId maps to a Core host id through its live link or its saved entry; a link whose host cannot be named yet queues (`flushPendingDeepLinks`, from `ShellServices`) instead of dropping. Folders opened with the app (`open -a Hoorse /path`) arrive as Application `openFiles` (nsh.json declares the folder type): `openFolderPath` queues the folder until the hosts load and the startup route settles, then the add-project handler (host chooser) or the local/only host fallback opens a new session in it, in the window (brought back when it is closed), whether the folder launched the app or arrives after. |
| Corner | `window/chrome.ts`: `topLeftObstruction()` is the 78×45 traffic-light area (none in full screen). `sidebarOwnsTopLeft()` is true while the docked sidebar sits under the lights. `sidebarToggleOwner()` returns `"window"` (lights showing: the toggle sits beside them), `"content"` or `"none"` (route without a sidebar). `headerLeadingInset()` is the 78 pt a header pads when it owns the corner. |
| Corner regions | `WindowChromeRegion corners="none" \| "top-left" \| "top-right" \| "both"` (desktop-window.tsx) marks which top corners a pane holds. Regions nest and intersect; outside any region a pane holds both. A `ScreenHeader` or `SidebarMenuToggle` in a region without the top-left corner adds no traffic lights inset and no toggle slot. `ownsWindowChromeCorner(corner)` and `windowChromeCorners()` read it while rendering. |

## Quitting

`onQuitRequest(cleanup, options?)` joins the app's quit, implemented in `lifecycle/quit.ts` as main.ts wires it to `before-quit`. It returns the function that leaves:

```ts
// The system feature's installLocalDaemon:
const leave = onQuitRequest(async () => (await getLocalDaemon()).stopOwned(), {
  holds: mayOwnLocalDaemon, // main.ts mayOwnLocalDaemon: may this app own the running daemon?
  closeTransports: () => closeLocalDaemonConnections(core), // main.ts closeAllTransportSessions
});
```

- While anyone has joined, ⌘Q, App › Quit, the Dock's Quit and the system ending the session (log out,
  restart, shut down: `Application.setQuitRequestOptions({ system: true })`, as main.ts quits on
  powerMonitor's `shutdown`) reach the lifecycle through NSH's `quitRequest`, which holds the quit until
  `Application.quit()`:
  1. When no participant `holds` (nothing this app started runs), the app quits at once.
  2. Otherwise the windows hide, each participant's `closeTransports` runs, and every cleanup runs at once.
  3. The app quits once all settle, or after `QUIT_DEADLINE_MS` (22 s, main.ts
     `LOCAL_DAEMON_STOP_DEADLINE_MS`). A failed cleanup is logged; the quit goes on.
- Nothing asks first: OpenCode is the user's shared service and keeps running, so there is no quit confirmation, and the shell has no `confirm` step.
- `requestQuit({ restart? })` runs the same sequence from code, e.g. a "Restart to update" button.
- `quitPhase()` is `"idle"` or `"stopping"`.
- With no participants, nothing listens and the platform's own quit is unchanged. In a browser and on iOS
  and Android nothing listens either (no quit request to hold there).
- NSH keeps no window caches to save (`flushWindows` has nothing to wait for), and an NSH app gets no SIGHUP, SIGINT or SIGTERM. There is no `registerExternalQuitSignals`.
- Not covered: `Application.quit()` and `Application.restart()` called directly don't run participants;
  `Application.on("quit")` (nsh/desktop) is the last-moment cleanup for those, with 200 ms in all; it cannot
  wait for a daemon.
## App and window activity (`window/activity.ts`)

All are reactive and safe to read in module-scope computeds.

| | True when |
|---|---|
| `appLifecycle()` | NSH `lifecycle`: `"active"` in front, `"inactive"` visible without the focus, `"background"` hidden |
| `appActive()` | the app is frontmost |
| `focusedAppWindow()` | the window with the keyboard focus, null while another app has it |
| `mainWindowFocused()` | the main window has the focus (in a browser: lifecycle `"active"`) |
| `appVisible()` | the window is open, on screen and not minimized, and the app is not in the background (isAppVisible). In a browser, where `windowState()` is null: the page is not in the background |
| `appActivelyVisible()` | visible, frontmost and the main window focused (isAppActivelyVisible): notification suppression |

### Pausing data demand (`window/data-demand.ts`)

Reads pause while nobody sees the app: readers pass `enabled && useAppDataActive()`,
and React Query stops refetch intervals in the background and refetches on return. Here:

| | Does |
|---|---|
| `appDataActive()` | Alias of `appVisible()` |
| `whileAppDataActive(start, options?)` | runs `start` when demand starts and its returned stop when it ends; also the hook to reconcile on return (subscribeToAppResume) |
| `retainWhileAppDataActive(target, options?)` | `retainWhileMounted` that releases a Core resource or store (`retain()`) while hidden; it keeps its value and reads again when retained |
| `pollWhileAppDataActive(run, intervalMs, options?)` | runs `run` every `intervalMs` while active |
| `useRetainedRead(target, isAnswered, options?)` | (layout/retained-panel.tsx, use-retained-read.ts) retains while active and the retained panel holding it shows; hidden, a target nothing has read retains until `isAnswered()` (data or a failure), then not until shown |
| `RetainedPanelActivity` / `useRetainedPanelActive()` | a panel kept mounted while hidden says whether it shows (components/retained-panel.tsx); the shell's sidebar frame follows `sidebarActive()` |

- Call them in a component body or an effect: they stop with that owner.
- Demand holds while the main window is on screen (`appVisible`) and `options.when()` (reactive)
  holds.
- `actively: true` also pauses while another app or window has the focus (`appActivelyVisible`), as session context, side chat and Machine data do.
- `pollWhileAppDataActive`:
  - runs at once when demand starts or returns and the last run is older than the interval
    (`immediate: false` turns that off);
  - skips a tick while the previous run's promise is pending;
  - logs a rejection.

```ts
// usage: the clock and the refresh only while the app is seen
pollWhileAppDataActive(() => void refreshUsage(hostId), 60_000);
retainWhileAppDataActive(store.daemonStatus, { when: () => sectionOpen() });
```

## Layout

```
┌ sidebar (288, 200–600) ┬ main column (min 400) ──────┬ side panel (400, min 320) ┐
│ chrome row 44 (lights)  │ screen header 44            │ tab rail 44               │
│ SidebarSlot             │ MainSlot (the route's screen)│ active tab (tab kind)     │
```

- `AppShell` holds two nested `ResizablePanelGroup`s. The sidebar is fixed-width and persisted (a stored 320, which every save stored in an earlier layout, reads as today's 288), with a
  hover highlight: a 1 pt foreground/25 line on its right border after 100 ms. The side panel is
  fixed-width, saved per device, with a 3 pt accent highlight after 150 ms on hover, or at once when
  pressed. The rest of the main area keeps 720 pt for main plus side panel, or 400 without it.
  Collapsing either column is instant.
- Visibility, from `sidebar/layout.ts`:
  - `chromeEnabled()`: the saved hosts are loaded, the route has a host that exists (or is
    history, automations, machine or open-project), and it is not settings.
  - `sidebarEnabled()`: `chromeEnabled()` and focus mode is off.
  - `sidebarDocked()`: `sidebarEnabled()` and the sidebar is open.
  - `focusModeActive()`: focus mode is on and the route is a session or folder; it hides both columns.
- State: `panelState()`, `setSidebarOpen`, `toggleSidebar`, `setSidebarWidth`, `sidebarWidth()` (clamped
  200–600), `setFocusMode`, `toggleFocusMode`, `viewportWidth`.
- The one `ToastHost` sits below the header on the wide layout. The compact layout puts it at the bottom, above
  the sidebar footer while the drawer is open and above the screen's composer lane (or archived callout, and the
  keyboard's lift) otherwise, so a toast never covers the nav rows or the bottom chrome: the footer and composer
  report their heights above the safe area through `layout/bottom-clearance.ts`.
- Sidebar callouts (contexts/sidebar-callout-*): `showSidebarCallout({ id, title, description?, actions?,
  priority?, dismissalKey?, dismissible?, onDismiss?, native?, testID? })` returns its remover (it
  removes that showing only; showing an id again replaces it in place). `activeSidebarCallout({ nativeOnly })`
  is the one to draw: the highest priority, the earliest shown among equals; `nativeOnly` keeps those marked
  `native`. `dismissSidebarCallout(id)` records its `dismissalKey` in Storage; a callout with a key shows only
  once the stored dismissals loaded. The sidebar draws it above its footer (`layout/sidebar-callouts.test.ts`).
- Slots (`createSlot`): `register(component)` returns a remover; the newest registration shows. A
  slot renders its fallback while nothing is registered. The outlet runs the showing component once (a
  keyed `Each` row): signals its lazy children read update them in place, never the whole component
  (`slot-outlet.test.tsx`).

| Slot | Props | Where |
|---|---|---|
| `SidebarSlot` | none | the sidebar's body, under its chrome row |
| `MainSlot` | (the route's screen) | `registerScreen` below |
| `SidePanelTabRowSlot` | `{ scope }` | the side panel's tab rail; default: the ui `Tabs` over the folder's tabs |
| `SidePanelHeaderActionSlot` | `{ scope }` | right of the tab rail, before the column's own toggle |
| `WorkspaceHeaderEditorSlot` | `WorkspaceHeaderSlotProps` | the session and folder headers' editor buttons; default: the shell's Open in Zed button (`FolderEditorButtons`, see Open in editor), which a registration replaces |

`registerOverlay(component)` adds to an app-wide layer that renders every registration, in order,
above the columns. Use it for surfaces that must stay reachable while the sidebar
is hidden (the host picker) and for services that host dialogs. It returns a remover.

Each registration and HoorseApp's children sit in an
`OverlayFocusScope`: while the keyboard focus is inside one, Escape is the overlay's (see
[Overlay keys](#overlay-keys-and-focus-regions)).

Headers (`headers/`, from `components/headers/`):

- `ScreenHeader`: 44 pt, surface0, bottom border, 20 pt left (the traffic lights' inset and 12 when its region holds
  the top-left corner) and 12 right; `left`/`right`. `ScreenTitle` is semibold.
- The sidebar toggle: in the docked sidebar's chrome row at its right end (12 pt in, the mockup's `.sb-top`); beside
  the traffic lights (`WindowSidebarMenuToggle`) while the sidebar is closed; in the header in full screen.
- `ScreenTitle`, `MenuHeader` (sidebar toggle + title), `BackHeader`. BackHeader's back button is
  src/ui's `Button variant="bare"` (`back-button`); Welcome's one action, Direct connection, is
  `tile-primary` (there is no Remote SSH).
- `FocusModeHeader` (`screens/workspace/focus-mode-bar.tsx`): the session and folder screens wrap their
  header in it. While focus mode is on (`focusModeActive()`), it shows the focus mode bar instead:
  - 44 pt, `surface0`, a bottom border, and it drags the window;
  - the traffic lights' inset alone where it holds the top-left corner (WindowChromeSafeArea
    "inline"), then a 2 pt slot;
  - a small `x` button (`workspace-exit-focus-mode`) with the tooltip "Exit focus mode ⇧⌘F" below it,
    after 300 ms, which leaves focus mode.
- `PageLayout`: p-4 pt-6, max width 720, 4xl title.
  - `corners` sets the window corners the page holds, as a `WindowChromeRegion`.
 - `corners="top-right"` drops MenuHeader's 78 pt inset and toggle slot. Use it for a pane right
    of one that holds the top-left corner, such as Settings' detail beside the settings sidebar. The settings sidebar itself goes in
    `<WindowChromeRegion corners="top-left">`.
- `SidebarToggleButton`, `SidebarMenuToggle`, `HeaderToggleButton` (an icon toggle with a shortcut
  tooltip).

Session and folder headers (the `WorkspaceDesktopHeader` right side):

- Order: `WorkspaceHeaderEditorSlot.Outlet`, then the panel actions, ending with
  `<SidePanelToggle scope={…} />`. There are no git actions.
- `WorkspaceHeaderSlotProps` is `{ scope, session }`: `scope` is the folder (the side panel's
  scope), and `session` is `{ hostId, sessionId }` on a session (null on the folder screen).
- The shell fills the editor slot (`headers/editor-buttons.tsx`). `activeSidePanelFile(scope)`
  (reactive) is the active file tab's `{ path, lineStart?, lineEnd? }` it opens at.

## iPad, Android and the compact layout (`platform/`, `layout/mobile-panels.ts`, `layout/MobilePanels.tsx`)

One shell for the Mac, iPad and Android (packages/app/docs/mobile.md). The platform facts come from
`platform/form-factor.ts`: `isCompact()` (the window narrower than 600 pt, reactive), `isNative`,
`isDesktop`, `isMacOS`, `isIOS`, `isAndroid`, `isNative`. The desktop bridges (editors, Finder,
the default app, the folder picker) gate on `isMacOS` (`platform.os`), never `process.platform`: that names the
machine running the runtime, the Mac under every headless test, so a headless `platform: "android"` run would
still offer them. Read the breakpoint inside JSX or an `If`:
a component body runs once, so an early `if (isCompact()) return …` would never swap when an iPad
enters or leaves Split View.

| Layout | Where | What the shell does |
|---|---|---|
| Wide, pointer | the Mac | traffic lights (20, 20), 44 pt header rows, panes (`layout/panes.ts`), docked sidebar, side panel column |
| Wide, touch | iPad, Android tablets (≥ 600 pt) | `HEADER_INNER_HEIGHT` 44, no traffic lights (`topLeftObstruction` is null), the shell pads the left and right safe areas, headers and the sidebar pad the top and bottom ones |
| Compact | phones, iPad Split View < 600 pt | `CompactHeader` (56 pt row, the top inset above: none on a phone, 8 pt in a narrow Mac column), the sidebar as a full-width drawer over the session, the side panel as a bottom sheet, Settings as a stack with a root list |

**Safe areas** (`platform/safe-area.ts`): `safeInset(edge, extra)` is a padding: `env(safe-area-inset-*)` on
Android (follows rotation natively), the surface's numbers on iOS (a rotation may show the old inset for a frame),
plain `extra` elsewhere; `safeInsets()` the numbers (zero on the Mac).
- NSH gaps: inside a NavPage `env()` is the page's insets, which the platform reports; headless runs report none, so
  a page's top inset is 0 there (`insets_of` in nsh-core takes it for a header's). iOS's `safeInset` reads the
  surface's numbers so the main column's pages pad the status bar in the iPad tests too.

**Headers** (`headers/index.tsx`): `ScreenHeader`, `MenuHeader`, `BackHeader` and `PageLayout` switch to
their compact branches by themselves; `CompactHeader { navigation: "menu" | "back", title, subtitle,
loading, actions, onBack }` is the phone header (compact-header.tsx). The sidebar feature puts
`SidebarCloseButton { onPress }` (the round X, `marginRight` 8 + the right inset) at the end of its
first row in the drawer, as left-sidebar.tsx's MobileSidebar does. On the Mac `CompactHeader` sits in the
title bar (compact-header.tsx's `WindowChromeSafeArea placement="inline"` and `TitlebarDragRegion`): it keeps the
traffic lights' inset while its region holds the top-left corner, drags the window, and its menu island is
`SidebarMenuToggle` (the hamburger on compact, the spacer under the window's toggle on a wide window), so a
narrow column on a wide Mac window can take it (adaptive-workspace-chrome.tsx). `CompactHeader` and
`SidebarCloseButton` give their icon buttons, `actions` included, the `header-island` chrome
(`IconButtonChromeProvider`): large, round and `foreground-secondary` at rest, so actions pass plain `IconButton`s.

**Horizontal scrollers** (contexts/horizontal-scroll-context.tsx): `registerHorizontalScrollOffset(id, offset)`
and `unregisterHorizontalScrollOffset(id)`; while any is scrolled right past 1 pt (`horizontalScrolledRight()`),
the drawer's open swipe doesn't bind (gestures.ts `failWhileScrolled`). A diff's or code block's horizontal
scroll reports its offset when a drag ends (see Requests).

**The drawer** (mobile-panels/): one selection `mobilePanel()` = `{ target: "agent" | "agent-list",
revision }`. Commands: `showMobileAgent()`, `showMobileAgentList()`, `toggleMobileAgentList()`,
`dismissMobileAgentList()`, `openRootAgentList()` (Back from a chat, see Android Back below);
`toggleSidebar()` and the header's menu button route to the drawer in the compact layout. `sidebarOpen()` is the drawer or the dock, `sidebarPresentation()` is `"overlay" |
"dock" | "hidden"`. The position is an animated value bound to two native pans: a rightward pan on
the session opens (`activeOffsetX` 15, `failOffsetY` 10), a leftward pan on the drawer closes; past a
third of the width or 500 pt/s it goes through. Motion is 220 ms on `bezier(0.25, 0.1, 0.25, 1)`, the
backdrop the app's scrim (black at 52 %, `SHEET_BACKDROP_OPACITY`). `isMobilePanelActive(panel)` / `settledMobilePanel()` read the panel the
drawer rests on (SettledPanelContext); `mobilePanelMoving()` while it moves. Settling off the agent on
iOS and Android dismisses the keyboard (`Keyboard.dismiss`, which unfocuses the input). A focused surface that
must keep horizontal drags calls `blockMobilePanelOpen()` (returns the release). Opening a route
closes the drawer, unless a switch holds it (chat-handoff/drawer-hold.ts): `holdMobileDrawerUntilShown({ hostId,
sessionId })` keeps it over the switch until `releaseMobileDrawerHold(target)` (the session screen, in the
commit that shows its history) or `DRAWER_HOLD_CAP_MS` (100) from the navigation. Android Back, newest listener first (the app root's catch-all in `root.tsx` runs last): on a compact phone a
session's Back opens the session list, which is the root of Back (`openRootAgentList()`; `isRootAgentListOpen()` holds
while the selection is still the revision Back opened it at, so any later change ends it). Back on the root list leaves
the app through `leaveApp()` (`platform/leave-app.ts`: the native `moveTaskToBack`, the activity kept; NSH's own
`exitApp` only when that module is missing or answers false). A list the user opened, or one still moving, closes
first. Elsewhere Back goes back in the route history, and at its root the catch-all leaves the app.

**Side panel sheet** (`panels/SidePanelSheet.tsx`): where the main column can't hold the chat beside
the narrowest panel (`sidePanelPresentation() === "sheet"`: every phone, Split View, a narrow Mac
window), an open side panel is a bottom sheet (92 %, its one snap point; a drag down on
its handle or header, the X or Android Back closes it):
the active tab's icon and label, the tab row (`SidePanelTabRowSlot`) and the tab's body.
`sidePanelSheetVisible()` says it shows. The sheet has its own per-folder `sidePanelSheetOpen(scope)`
(never persisted), apart from the column's `open`: `revealSidePanel(scope)` / `hideSidePanel(scope,
presentation?)` (open.ts) open the column (leaving focus mode) or raise the sheet by the presentation
now, and `openInSidePanel` reveals that way. `isSidePanelShowing` applies one rule (focus mode
hides the column, not the sheet). The shell runs WorkspaceChatColumn's effects for the route's folder
(`installSidePanelRouteEffects`): handoff.ts (a raised sheet becomes the column when it fits and the
sheet again when it doesn't; a column the user opened stays hidden when the window narrows) and
useRouteFocusChanges (leaving the route puts its sheet down). It uses src/ui's `BottomSheet` (`ui/mobile/bottom-sheet`).

**Settings stack**: `toggleSettings()` opens `{ kind: "settings", page: SETTINGS_ROOT_PAGE }`
(`/settings`, `page: ""`) in the compact layout, the root list; Saved hosts (`DEFAULT_SETTINGS_PAGE`) from 600 pt up. `parseRoute`
and `routePath` keep the empty page. Settings' own compact pages are the settings feature's.

**Launch** (`platform/launch.tsx`, native-splash/): NSH leaves the system launch screen at the first
frame and can't hold it, so on iOS and Android a cover that looks like it (nsh.json `launchScreen`:
`palette-black`, the 600 px logo at 200 pt) stays over the app while anything holds the launch, and
fades out (150 ms iOS, 200 ms Android) a frame after the last hold, or at `LAUNCH_CAP_MS` (5 s).
The startup splash holds it; a screen that can show content from storage calls `holdLaunch()` in its
body (`useNativeSplashHold(true)`). `launchEnded()` is reactive.

**Lifecycle**: `appVisible()` / `appActivelyVisible()` on iOS and Android are `lifecycle() === "active"`
(utils/app-visibility.ts with `native` true), so data demand runs there. `useAppForeground(fn)` runs
`fn` each time the app comes back from the background (Core's reconnects), `useAppBackground(fn)` as
it leaves; call them in a component.

**Desktop-only, guarded**: `desktopWindows` (not a browser, not iOS or Android) gates the application
menu and the quit request; iOS and Android have no traffic lights, window toggle or title-bar drag.

**Orientation**: iOS from nsh.json (iPhone upright, iPad every way). Android has no nsh.json key, so
on Android the shell is the one page of a header-less `NavStack` asking `supportedOrientations:
["portrait"]`.

**Keyboard** (`platform/keyboard-shift.tsx`, keyboard/shift/): `keyboardShift()` (the keyboard's
overlap above the safe area's bottom; iOS ignores < 120 pt, the accessory bar), `contentKeyboardShift()`
(0 inside a `KeyboardContainerInsetScope`, whose container stands on the keyboard itself, as `BottomSheet` does), `keyboardWindowInset()` (for
modal overlays), `KeyboardTranslateView { enabled, bottomClearance, keyboardGap }` (lifts its content
by `resolveKeyboardLift` with the keyboard's duration; a plain view on the Mac), `KeyboardFillView
{ fill }` and `keyboardAnchor()`. Plain layout that ends at the keyboard uses
`env(keyboard-inset-height)`.

**Window layout** (`platform/window-layout.tsx`): `windowLayout()` on iOS and Android with the
display's divisions from `reservedRegions()`; `desktopDivisionLayout()` sizes the docked sidebar to a
fold's left half and `WindowLayoutDivisionGap` fills the hinge. The model functions are
exported as they are.

**Testing**: headless sizes as packages/app/docs/mobile.md lists (`src/app/mobile.test.tsx`, probe app
`testing/mobile-app.tsx`); drawn on the devices with `scripts/device-test.sh android|ios
src/app/mobile.device.test.tsx` (screenshots in `artifacts/mobile/<platform>/app-*.png`). Headless
Android reports a header-less page's top inset as 0 where the device reports the status bar; the
tests read the page's inset from the probe.
## Routes

```ts
type Route =
  | { kind: "startup" } | { kind: "welcome" }
  | { kind: "session"; hostId: string; sessionId: string; archived?: boolean }
  | { kind: "new"; hostId: string; folder?: string; draftId?: string; draftHostId?: string }
  | { kind: "folder"; hostId: string; folder: string }
  | { kind: "host-automations"; hostId: string; status?: AutomationStatus; sessionId?: string }
  | { kind: "history" } | { kind: "automations"; status?: AutomationStatus }
  | { kind: "machine" } | { kind: "open-project" }
  | { kind: "settings"; page: string; hostId?: string; directory?: string };
type AutomationStatus = "runnable" | "ended";
```

- `hostId` is a Core host id (`core.host(id)`), not a daemon serverId.
- `new` takes the `buildNewSessionRoute` parameters:
  - `folder`: the project the form opens on, e.g.
    `navigate({ kind: "new", hostId, folder })` for "New session in this project";
  - `draftId`: a draft to resume;
 - `draftHostId`: the draft's host.

  Another folder or draft is another route, so it makes a new screen. The parameters persist with
  the last route, and its path is `/h/<host>/new?folder=…`.
- Optional params. Each is part of the route's key, so changing one makes a new screen; without
  them, keys and paths are as before. `parseRoute` drops invalid ones.
  - `session.archived` is History's read-only open of an archived session (`buildArchivedSessionRoute`,
    `?archived=1`): the screen keeps it instead of leaving.
    - It is not saved as the last route (`isRestorableRoute`), so Settings' return and the next
      launch keep the last live session.
   - When it goes live (Unarchive), the session screen calls `rememberLastRoute(route)`, which
      saves it as the live session; the route keeps `archived`.
 - `host-automations.status` and `automations.status` are the list's first filter (`runnable`
    when absent). `host-automations.sessionId` lists what that
    session created ("Created by this session").
 - `settings.directory` is the folder the MCP page opens on (`mcp?directory=`). It needs `hostId`. There is no `projectId`: an address with one opens the Projects list.
- `route()` is reactive.
- Navigation: `navigate(to, { replace? })`, `back()`, `canGoBack()`. The history is a back stack: it keeps no
  forward entries, so `back()` drops the entry it leaves and the next `navigate` pushes onto what remains.
- The stack: `stack()` is the current stack, the run of settings entries ending at the
  current one on Settings (the compact Settings stack), else the history up to it. `dismiss(n)` pops `n`
  entries (never past the stack's first), `dismissAll()` pops to the first, and `dismissTo(route)` pops back
  to the newest earlier entry equal to `route`, else replaces the current one. `SETTINGS_ROOT_PAGE` (`""`)
  is the compact Settings list.
- Settings: `toggleSettings(page?)` and `closeSettings()` land as `settingsCloseAction` says: on the compact
  layout Back pops, wide the remembered last session replaces Settings, and with none the startup route does.
- Helpers: `routePath`, `routeKey`, `sameRoute`, `parseRoute`.
- `registerScreen(kind, Screen)` sets the screen for a route kind (`ScreenProps<K>` = `{ route }`; a new
  route makes a new screen) and returns a remover. Until a feature registers one, the shell shows a
  placeholder; Welcome and the startup splash are real.
- `MainSlot` is a NavStack of pages with no header, transition or native back (the Mac's unused Escape, Option+Left
  and ⌘[ do nothing). Settings, and each page of the compact Settings stack, opens over the page below it, which
  stays mounted under it, so closing Settings or going Back shows that page as it was left. A covered page keeps its
  action registrations, off until it shows again (`usePageShown()`, read by `registerAction`).
- Path links (`navigation/path-links.ts`), from `assistant-file-links/path-open.ts`: the timeline's
  inline paths, tool-call files and Markdown links.

  ```ts
  openPathLink({ hostId, folder: scope?.folder ?? null, path, lineStart?, lineEnd? })
  ```

  - A file opens in a file tab of the folder's side panel at its lines: `path` folder-relative,
    or absolute outside the folder.
  - A folder inside the folder is revealed and expanded in Files (`revealInFilesTab`, `expand`).
  - A folder outside it (absolute, `../…`, or under `~`) navigates to `{ kind: "folder", hostId,
    folder }`.
 - A trailing `/` names a folder, and a link with a line is a file. For any other path the host is
    asked (`ShellHosts.isDirectory`): a dotted name can be either. A path inside the folder is
    listed. One outside it (absolute or under `~`) cannot be listed, so the daemon says what it is
    (`statOnly`); a daemon too old for that leaves the link a file.
  - It resolves to where the link went (`PathLinkDestination`), or null: an empty path, no
    folder for a file, or a newer link opened meanwhile. `cancelPathLinks()` drops a pending
    open.
  - `resolvePathLink` decides without opening.
 - The timeline has a fuzzy fallback for a missing nested relative file
    (`resolveMissingNestedRelativeFile`).
- Startup (`startNavigation`) waits for the saved hosts, then:
  1. the last route, if it is restorable and its host still exists;
  2. else New session on the first host;
  3. else Welcome.
- The last route is saved on every change. Restorable kinds: session, new, folder,
  host-automations, history, automations and machine.

## Actions

```ts
const off = registerAction({
  id: "session.new",                     // defaults come from DEFAULT_ACTIONS[id]
  when: () => currentHost() !== null,    // reactive; ANDed with the default's condition
  run: (ctx) => createSession(),         // ctx.source: keyboard | menu | palette | button | api
});
```

- `DEFAULT_ACTIONS` lists every macOS shortcut from `keyboard-shortcuts.ts` with the action catalog
  (`actions/catalog.ts`): title, Help section, keys, condition, note, and the catalog's `keywords`
  (Help's search text it doesn't show), `menuTitle`, `pendingTitle`, `icon` and `iconStrokeWidth`.
  Help lists a section's rows in the table's order. It also names the catalog's actions without a
  key (`session.restore`, `session.mark-read`/`-unread`, `session.reload`, `session.copy-id`,
  `file.copy-path`, `folder.copy-path`, `folder.copy-branch-name`, `session.side-chat`);
  `actionMenuTitle(id)` is a row menu's label. Keys are NSH keymap strokes (`mod` = ⌘); `"escape escape"` is a chord (1.5 s).
- A spec may override `title`, `section` or `shortcut` (`null` for none), and set `keyWhen` and `repeat`.
- `reason?: () => string | null` (reactive) says why an action cannot run now, or null: it turns the action off
  (`enabled()` is false while it is not null) and `action(id).reason()` returns it. The side panel's "+" menu shows it under
  New Side chat (`newTab.sideChat.reason`); `when` stays for conditions with no message.
- The newest registration of an id wins; its remover brings the earlier one back.
- `ActionKeymap` (mounted by `HoorseApp`) binds every shortcut of every registered action:
  - A key with no applicable action passes through to the focused view.
  - Defaults with a focus scope only fire while it holds.
  - A key an open overlay owns is not bound ([Overlay keys](#overlay-keys-and-focus-regions)).
  - Each stroke is bound again only when its actions change. In NSH the newest binding of a key
    wins, so a screen's or an overlay's own `keymap.bind` stays on top when an unrelated action
    registers.
  - Inputs report the focus with `focusScopeHold("message-input" | "editable")` (focus and blur; the
    newest hold wins, none is `other`), features with `setCommandCenterOpen` and
    `setBackgroundCommandAvailable`.
- Lookups: `actions()`, `action(id)`, `runAction(id, ctx?)` (false when missing or disabled),
  `shortcutOf(id)`, `shortcutLabel(stroke)` ("⌘⇧N").
- Shortcuts can't be rebound: the keys are the defaults, and Settings › Shortcuts lists them
  read-only. A custom key saved by an earlier version (`@hoorse:keyboard-shortcut-overrides`) is
  ignored.
- `ActionContext.anchor` (`ActionAnchor`): the control that ran the action, as an `Overlay` anchor
  (a view ref, a point or a box). A button passes it so the action opens its popover there.
- `hosts.open` ("Hosts", unbound) is the sidebar's Hosts button, which calls `openHosts(anchorRef)`:
  - The sidebar runs `runAction("hosts.open", { source: "button", anchor: hostsButtonRef })`.
  - The hosts feature registers the action and renders the host picker with `registerOverlay`. It
    shows anchored at `ctx.anchor` (top-start, min width 240), or as a sheet without an anchor.
  - The picker itself (rows with status dots, search, Add host, host settings) is feature UI, so the
    shell only defines the id.
- Split ids, one per row of the table:
  - `folder.tab.navigate.previous` / `.next`;
  - `session.navigate.previous` / `.next`;
  - `message-input.focus`, `message-input.model-toggle`, `message-input.effort-cycle`,
    `message-input.mode-cycle`.

The shell registers (`actions/shell-actions.ts`): `sidebar.toggle.left` (⌃B), `sidebar.toggle.right`
(⌘L, ⌃`), `sidebar.toggle.both` (⌘.), `folder.focus.toggle` (⇧⌘F), `settings.toggle` (⌘,), `settings.close`
(Esc on settings), `folder.tab.target.files` (⇧⌘E), `folder.tab.close.current` (⌘W),
`folder.tab.navigate.previous/next` (⇧⌘[ / ⇧⌘], and ⌥⇧[ / ⌥⇧] as second defaults).
There is no New terminal (⌃⇧T) or Changes (⇧⌘G) action; Side chat has no Help row.

The sidebar toggle's tooltip shows ⌃B, the real binding.

## Side panel

- Scope: a folder on a host, `{ hostId, folder }`. Each folder keeps its own tabs, active tab,
  preview tab and open state; the column width is per device.
- `activeSidePanelScope()` comes from the route: a folder route is its folder; a session route is
  the session's folder (resolved through the Core).
- Add more resolvers with `registerSidePanelScopeResolver(route => scope | null)`; the newest wins.
- `openInSidePanel({ scope, target, preview?, reveal? })` returns the tab id:
  - it selects the tab already showing that resource;
  - else, for a preview, it fills the preview tab (not while that tab has edits);
  - else it adds a tab.
- `target.kind` names a tab kind. Files (`{ kind: "files" }`) is the one fixed tab; Changes and
  terminal tabs do not exist, and saved `terminal`, `changes` and `commit_diff` tabs are dropped
  at load.
- Tab kinds: `registerPanelTabKind({ kind, title, icon?, tooltip?, resourceKey?, persist?, focusOnOpen?, unread?, status?, beforeClose?, render })`.
  `focusOnOpen` marks a tab the user types in (a side chat): opening it gives the side
  panel the folder's focus (see Pane focus).
  `render` gets `{ scope, tabId, target(), active() }`; a kind without a registration shows a
  placeholder.
- A tab's presentation: `tabTitle(target)`, `tabIcon(target)` and `tabTooltip(target)`. Files has a
  built-in one until its kind registers. `tabUnread(target)` (the kind's `unread`, reactive) is the row's
  unread dot, which the panel's row passes to ui `Tabs` (shown on inactive tabs only: tab-row.tsx), and
  `tabStatus(target)` (the kind's `status`: an `ActivityState` or null) the status mark drawn on a
  session tab's glyph (workspace-tab-presentation.tsx `statusBucket`), which the row passes to ui `Tabs` `status`
  (`StatusIcon`). The composer's /btw tab sets `unread`.
- Sessions in the panel (`panels/session-tabs.ts`, agent-tracks.tsx `openHiddenSubagent`, use-parent-agent.ts):
  `openSessionInSidePanel({ hostId, sessionId })` shows a subagent or parent in the route folder's panel. It
  selects a `session` or `side-chat` tab already showing that session, else adds a `{ kind: "session", hostId,
  sessionID, independent? }` tab (`independent` when the session's folder isn't the scope's). It opens the
  session's route instead where the panel can't take it: no scope, another host, the route's own session, or no
  `session` kind registered (`SESSION_TAB_KIND`; the session feature registers it, see Requests).
- Store functions: `sidePanel(scope)`, `selectSidePanelTab`, `closeSidePanelTabs`,
  `selectRelativeSidePanelTab`, `setSidePanelOpen`, `setSidePanelWidth`, `purgeSidePanel`.
- Per-tab state (`FolderTab.state`, `fixedTabStates` and `setTabState`):
  - Each tab has its own JSON state for its kind: collapsed files, a tree rail's visibility, a sort.
    Closable tabs keep it on the tab. Files keeps its own on the panel (`fixedTabStates.files`).
  - It is saved with the panel. A closable tab's state lasts while the tab is open, and across
    launches when its kind persists. A retargeted tab keeps it; a preview tab given a new resource
    starts without.
  - Typed: define a bag once per kind and read it in the tab (reactive):

    ```ts
    const filesState = defineTabState<FilesState>({ parse: parseFilesState, fallback: DEFAULT_FILES_STATE });
    const state = () => filesState.get(props.scope, props.tabId);
    filesState.update(props.scope, props.tabId, (s) => ({ ...s, showHidden: !s.showHidden }));
    ```

    - `parse` gets the saved, unvalidated JSON. It returns the state, or null for an older shape
      or a corrupt save, which then reads as `fallback`.
    - The bag also has `set` and `reset`.
    - Values must survive JSON. Store a new object to change the state: values compare by
      reference.
  - Raw API: `sidePanelTabState(scope, tabId)` and `setSidePanelTabState(scope, tabId, json |
    undefined)`. A tab's render props carry the same pair, as `state()` and `setState(next)`.
- `addSidePanelTabs(scope, targets)` adds a tab for each target no
  tab shows yet, after the others.
  - It leaves the selected tab, the preview tab and the column's open state as they are.
  - Files targets add nothing.
  - It returns each target's tab id: new, existing or fixed. Use it for a reconcile.
- Closing (side-panel/panel.tsx closePanelTab):
  - `requestCloseSidePanelTab(scope, tabId)` is a user's close; the default tab row's ✕ and ⌘W use
    it.
    - The kind's `beforeClose({ scope, tabId, target })` runs first: resolve false to keep the tab. A
      rejection keeps it and shows a toast.
    - It resolves true once the tab is gone. A second request while one runs shares the promise.
    - A feature's own tab row should call it instead of `closeSidePanelTabs`.
  - `closeSidePanelTabs` removes tabs unconditionally (reconciles, purges).
 - Files are read-only, so there is no unsaved-edits machinery: no modified mark, no
    "Unsaved changes" prompt, and a preview tab is always replaced by the next look-up.
- `sidePanelColumnVisible()` is true when a scope exists, its panel is open, focus mode is off, the
  window leaves 720 pt beside the sidebar, and no screen suppresses it.
- `useSidePanelSuppressed(when?)` hides the column while `when()` holds (default: always) and the
  calling component lives. The folder screen's loading, missing, failed and unreachable states call
  it, because they render without the panel (`renderWorkspaceScreenGateShell`).
  - The panel stays open with its tabs, and shows again when `when` turns false or the screen goes.
  - No `SidePanelToggle` shows meanwhile, and `sidePanelShowing(scope)` is false.
  - The pane focus doesn't move to the chat for it.
  - `sidePanelSuppressed()` reads it.
- The toggle (`panels/SidePanelToggle.tsx`, side-panel/toggle-button.tsx and `SidePanelToggle`):
  - Owners (`resolveSidePanelToggleOwner`), with the window's traffic lights:
    - the column draws its own toggle at the right of its tab rail while it shows;
    - a header's `<SidePanelToggle scope={…} />` shows only while the panel is hidden.

    Without traffic lights (full screen), only the header's shows.
  - It is `panel` with the tooltip "Toggle side panel ⌘L", and test id `side-panel-toggle`.
    Only one shows at a time.
  - `sidePanelShowing(scope)` is open, not hidden by focus mode, and in a column.
  - `revealSidePanel(scope)` opens the panel and leaves focus mode. `hideSidePanel(scope)` closes
    it.
- `activeSidePanelFile(scope)` returns the active file tab's path and lines (reactive).
- Mounting a tab's body (`panels/SidePanelColumn.tsx`):
  - The column keys the active tab's body by folder, tab id and kind only. Writing the tab's state
    (`defineTabState`, `setState`) or retargeting it re-renders through the
    body's own reads (`target()`, `state()`) and never remounts it. Selecting another tab, or
    registering its kind again, mounts a fresh body.
 - Latch, `useLatchedBoolean(open)` (side-panel/column.tsx): a folder's tab body mounts
    only once its column first shows. Afterwards it stays mounted while the column is hidden
    (closed, focus mode, a narrow window, suppressed), so reopening keeps its scroll and state. A
    panel that was never shown mounts no tab: its tabs do their work on first show.

### Pane focus (`panels/pane-focus.tsx`)

Which pane of a folder's workspace has the user: the chat (the main column) or the side panel. Each
pane binds its own keys (⌘F, ⌘G) only while it is interactive, so ⌘F goes to the pane the user is
in. The side panel store exposes `focus`, `FocusArea` and `usePaneFocus` (`isInteractive`).

```ts
const pane = usePaneFocus();   // in the component body
effect(() => {
  if (!pane.interactive()) return;
  cleanup(keymap.bind("mod+f", openFind, { when: "always", overFocused: true }));
});
```

- The shell wraps the main column (`pane: "chat"`) and the side panel's body (`"panel"`, with its tab)
  in a `PaneFocusArea`. A press or the keyboard focus inside one gives its pane the folder's focus;
  the tab rail is outside.
- `usePaneFocus()` returns `{ pane, focused(), interactive(), focus() }`. Outside every pane (a dev
  entry, a dialog) it is always interactive, so content behaves as before.
- `interactive()` holds when the folder is the one on screen and:
  - the chat: it has the focus, or the side panel column isn't showing;
  - the panel: the column shows, it has the focus, and its tab is the selected one.

  On a route without a folder, the main column is always interactive.
- `sidePanelFocus(scope)` (reactive, `"chat"` by default, not saved) and
  `setSidePanelFocus(scope, pane)` read and move it, e.g. for a key that focuses the composer.
- `paneFocused(scope, pane, tabId?)` and `paneInteractive(scope, pane, tabId?)` answer for any pane.
- The chat takes the focus:
  - when the column stops showing (hidden, focus mode, or a window too narrow for it);
  - when the selected tab closes;
  - after `addFileToChat`.

  A `focusOnOpen` tab kind gives the panel the focus as it opens.
- The hide and show handoff (side-panel/layout.tsx, keyboard-handoff.ts):
  - A column hidden while the panel had the focus takes it back when it shows again; one hidden
    while the chat had it leaves it with the chat.
  - A keyboard focus left inside the hidden column moves to the composer (`message-input.focus`), so
    the next key doesn't type into a hidden tab. NSH names no focused view, so the panel's
    `PaneFocusArea` tracks it with `onFocusIn`/`onFocusOut`.
- A press on a control counts too. NSH's touch events name no element to test against an exempt selector (buttons, links, tabs). A control's own press runs after the touch, so one that moves the focus still has the last word.

## Keyboard state

- `modifierKeys()` returns `{ meta, shift, alt, ctrl }` held (reactive).
- `shortcutBadgesVisible()` is true once ⌘ has been held without ⇧ for `SHORTCUT_BADGE_DELAY_MS`
  (150 ms). Pressing ⇧ meanwhile hides the badges until ⌘ goes down again, as in
  `keyboard-shortcuts-store.ts`. The sidebar's row numbers read it.
- NSH has no app-wide modifier state, so the shell gathers it from three sources on the main
  window's root view:
  - `onKeyDown`/`onKeyUp` bubbling from a focused view, including a modifier's own key ("Meta"…);
  - `onMouseMove`, which NSH also fires when a modifier changes under a resting pointer;
  - the window losing focus, which clears everything.
- Limit: native text inputs keep their key events. While the composer has focus and the pointer is
  outside the window, a held ⌘ goes unseen. Real AppKit was probed with synthetic (cua) events: key
  events from a focused view arrive, including `Meta` releases. A `Meta` key-down was not observed
  from synthetic input; real hardware is untested.
- Other windows can feed the tracker with `modifierTrackingProps` (the root view props),
  `noteModifiers`, `noteKeyEvent` and `resetModifierKeys`.

## Overlay keys and focus regions


Why the shell needs it:

- In NSH a `keymap` binding that fires consumes its key before a Dialog's native `closeOnEscape`.
  The newest binding of a key wins, whatever `overFocused` says.
- So without a claim, Settings' Escape (`settings.close`) closes Settings under an open dialog.
- A Popover's or Menu's Escape already comes before every binding.

Claims (`input/overlay-keys.tsx`, `useOverlayRegistration`):

- `useOverlayKeys(open, claim?)` claims while `open()` is true; `claim` may be a function, read
  reactively. `claimOverlayKeys(claim?)` claims until its returned function runs.
- `OverlayKeyClaim`:
  - `keys`: the keystrokes the overlay handles itself (default `["escape"]`).
  - `modal`: a dialog or sheet. No shell shortcut fires under it, whatever the key.
  - `allowedActions`: actions that act on the overlay and keep their keys.
- While a claim holds, `ActionKeymap` leaves the owned keys unbound (chords using them too), and
  the application menu drops their key equivalents. The overlay's own handling gets the key: NSH's
  Dialog closes on Escape, and the overlay's own `keymap.bind` runs.
- `OverlayFocusScope` claims Escape (or its `claim`) while the keyboard focus is inside it.
  - A dialog takes the focus as it opens, and its content counts as inside the view it is declared
    in.
  - The shell wraps `registerOverlay` and HoorseApp's children, so their dialogs need nothing more
    (`confirmDialog` is the system's alert, not an overlay).
  - It renders `absolute inset-0` and lets presses through.
- A dialog a page declares does not sit in any of those, so it needs one of these:
  - wrap it in `<OverlayFocusScope>`, or
  - call `useOverlayKeys(() => open(), { modal: true })`, which also stops ⌘N leaving the page
    behind it, or
  - have the dialog bind Escape itself while open (NSH's documented pattern), which now stays on
    top of the shell's.

  The ui `Dialog` cannot claim on its own: `src/ui` does not import `src/app`.
- Reads (reactive):
  - `overlayOwnsKey(k)`: a screen's own binding behind overlays stands down while this is true,
    as History's Escape should under its bulk confirm. An overlay's own bindings don't check it.
  - `overlayKeysClaimed()`, `modalOverlayOpen()`.
  - `overlayAllowsShortcut(actionId, k)`: what `ActionKeymap` checks.

Focus regions (`input/focus-region.tsx`): a part of a screen that owns keys while the focus is
inside it, for History's ⌘A:

```tsx
const list = createFocusRegion();
registerAction({ id: "history.select-all", when: () => list.owns() && canSelectAll(), run: selectAll });
<FocusRegionView region={list} focusOnMount class="flex-1">…rows…</FocusRegionView>
```

- Outside the region ⌘A is not bound, so a text field selects its text.
- `FocusRegionView` is a focus stop that tracks `onFocusIn`/`onFocusOut`.
- `focusOnMount` calls `region.focusIfFree()`. It takes the focus unless an overlay claims keys or
  another region holds it.
  - NSH does not say which view has the focus, so a text field outside every region does not count.
  - Mount the region with the screen, before its fields take the focus.
- On macOS a click leaves the focus where it was. A row's press calls `region.focus()`, which focuses the region's `tabIndex={-1}` wrapper.

## Host unreachable (`screens/workspace-unreachable.tsx`)

From `screens/workspace/workspace-route-state-views.tsx`. The session screen's
`SessionUnavailable` and the folder screen's route gate show it.

A route coming into focus retries its host (`navigation/host-retry.ts`, `useFocusedHostRetry`): the shell does it, screens call nothing.

- It covers session, new-session and folder routes (`HOST_RETRY_ROUTE_KINDS`), each time one becomes
  the current route: navigating, Back, and the startup route.
- It retries only while the app is visible and the host is `offline` or `error`. A connected,
  connecting or unstarted host is left alone, as `HostRuntime.retry` does.
- `retryRouteHost(route)` does it once and returns whether it retried.

- `<HostUnreachable hostId />` fills the view from the shell's hosts. Retry calls
  `retryHost(hostId)`, and Manage host calls `manageHost(hostId)`, which opens
  `{ kind: "settings", page: "host", hostId }`.
- `<WorkspaceUnreachable hostName connectionStatus lastError? onRetry onManageHost />` is the view
  alone.
  - A spinner and "Connecting" while connecting.
  - Otherwise "<host> is offline" or "Cannot reach <host>", then "Host status: …".
  - The last error is in red, three lines, with the whole text in a tooltip.
  - Retry and Manage host show once the host is offline or failed.
- `hostUnreachable(hostId)` (reactive) is true while the host is offline or failed: show the view
  then (agent-panel.tsx), and the session's own states otherwise.
- `hostConnection(hostId)` returns `{ status, lastError }`; also `hostLabel(hostId)` and
  `formatConnectionStatus(status)`.
- They read the optional `ShellHosts` members, which `coreHosts` implements over Core:
  - `hostLabel(hostId)`;
  - `connection(hostId)`: `HostLink.status` and `.error`;
  - `retryHost(hostId)`: `HostLink.retry()`;
  - `isDirectory(hostId, folder, path)`: `files.list` succeeds, or `files.stat` for a path outside the folder;
  - `sshHost(hostId)`: a remote host's `sshHostForRoutes(hostRoutes(entry).routes)` (Open in editor).

## The user's touches (`root.tsx`)

`HoorseApp`'s root view calls core's `noteInteraction()` (`core/cache/interaction.ts`) on every touch's start, moves, lift
and cancel, in the capture phase, so a view that stops a touch's propagation still counts it. A scroll is a touch the
scroll view takes over, which ends in a cancel. `openSidebarSession` notes a switch too (`sidebar/navigation.tsx`). The phone preload (`core/cache/preload.ts`) waits
until they have been quiet for 1.5 s. There is no window-level touch or scroll observer, and a scroll's glide after the
finger lifts isn't a touch: the preload restarts its wait from the lift. Test: `interaction.test.tsx`.

## Cross-feature commands (`feature-commands.ts`)

Some calls cross features: a path in the transcript asks Files to reveal it, and Files asks the
composer to take a file. These are commands, not actions: they carry a typed payload, and have no key, menu
item or Command Center row.

- The shell defines each command's id, payload and the call the asking side makes.
- The implementing feature registers the handler from its register function, with
  `command.handle(payload => …)`. That returns a remover; the newest handler wins.
- `command.available()` (reactive) is true while a handler is registered: offer the menu item only
  then.
- `command.run(payload)` returns false when no handler is registered, or the handler returned
  false.
- `featureCommand<P>(id)` defines more commands the same way.
- Paths in payloads are relative to the folder: POSIX, `""` for the folder itself.
  `folderRelativePath(folder, path)` makes them, and returns null for a path outside the folder.

### Reveal in Files: `files.reveal`

From `file-explorer/reveal-request.ts`.

- Asking (a folder path in the transcript, a file link's Reveal in Files):
  `revealInFilesTab(scope, path, { expand? })`.
  - `path` is folder-relative, or absolute inside the folder.
  - The shell runs the handler, then opens the scope's Files tab and the column.
  - It returns false for a path outside the folder (nothing opens), and false while no handler is
    registered (the Files tab still opens).
- Implementing (the files feature):
  `revealInFilesCommand.handle(({ scope, path, expand }) => revealInFiles(scope, path, expand))`.
  The payload is `RevealInFilesRequest { scope, path, expand }`. The handler records the request
  that its tree consumes once the Files tab shows: list and expand the ancestors, then select and
  scroll to the entry. It does not need to open the tab.

### Add to chat: `composer.add-file`

From `session/screen.tsx` `onAddToChat` and `attachments.folderDrop`.

- Asking (Files' file menu): `addFileToChat(scope, path, { selection? })`.
  - `selection` is `{ kind: "whole_file" }` (the default) or
    `{ kind: "line_range", startLine, endLine }`.
  - The file goes to the session showing the scope: the current route's session, when the scope
    is its folder. `chatSessionForScope(scope)` returns that session.
  - Show the item only while `canAddToChat(scope)` (reactive): a handler is registered and such a
    session exists. On a folder route or New session there is no chat.
  - It returns false when there is no session, the path is outside the folder, or no handler is
    registered.
- Implementing (the composer feature): `addToChatCommand.handle(({ session, folder, path, selection })
  => …)`.
  - The payload is `AddToChatRequest`.
 - The handler adds a `{ kind: "folder_file", path, selection }` attachment to
    `session`'s draft, whether or not that composer is mounted.
 - It focuses the composer's input when that is showing.

## Session actions (`session-actions.ts`)

`session/actions.ts` `openSessionActions`. One action runs at a time per session, and a failure becomes that session's action error.

```ts
const result = await runSessionAction({ hostId, sessionId }, "Archiving", () => sessions.archive(sessionId));
if (result.ok) navigate({ kind: "new", hostId });
```

- `runSessionAction(session, label, action)` returns `{ ok: false }` at once while another action of
  the session runs.
- `sessionActionState(session)` is `{ pending, error?, errorLabel? }` (reactive):
  - While `pending` is a label, the session's other actions are disabled and their reason reads
    "Archiving…".
  - `error` stays until `clearSessionActionError` or the next successful action.
- `failSessionAction(session, error, label?)` records an error without running an action (a failed
  send).
- The convention for showing errors:
 - The session screen shows `error` by its composer, via `resolveComposerSendError`, and calls `useSessionActionErrors(session)` while rendering.
  - While no mounted component has made that call for a session, its failures show as
    `toast.error("<label> failed: <message>")` instead, so no error is silent.
  - A feature that only needs a toast for a one-off error calls `toast.error(actionErrorMessage(e))`
    from `src/ui`.

## Desktop file bridge

Reveal in Finder and Open in default app, implemented in `editor-targets/ipc.ts` and
`default-app.ts`, following packages/app/docs/security.md "Desktop file bridge":

- `isLocalHost(hostId)` (reactive) gates the UI: a host whose Core entry is the local daemon.
- `revealPathInFinder({ hostId, path })` calls NSH's `revealPath` (a path nsh.json `fs.read` does not grant is refused).
 - Local hosts only; it does not recheck the daemon.
  - It expands `~` and requires an absolute path.
- `openPathInDefaultApp({ hostId, path })` hands `<resolved>` to NSH's `openPath` after these checks:
  - On every call, it rechecks that the host's connected daemon is the local daemon running now:
    the host's `serverId` must equal `~/.hoorse/hoorse.pid`'s.
  - It resolves symlinks.
 - The target must be a regular file with no execute bits and an allow-listed extension
    (`DEFAULT_APP_DOCUMENT_EXTENSIONS`).
- Failures reject with a `DesktopFileError`, whose `code` is one of:
  - `other-host`: "This file is on another host";
  - `not-openable`: "This file can't open in its default app. Use Reveal in Finder.";
  - `failed`: `open` failed.
- NSH has no `realpath`, and the app may only read the home folder. The
  bridge resolves the path one component at a time with `lstat`/`readlink`
  (`resolveRealPathWithinHome`), so a file outside the home folder, or a link leaving it, is
  refused.
- `configureDesktopFileBridge(overrides)` replaces the file system, `open` and the host checks in
  tests.

## Folder picker (`desktop/folder-picker.ts`)

The Browse action ("Choose or create a directory in Finder") uses NSH's `FileDialog.openFolder` (nsh.json
`"picker": true`): the system's open panel as a sheet of the app's window, with New Folder. NSH's `Picker` picks
files only.

```ts
configureAddProjectBrowse(folderPickerAvailable() ? () => pickFolder() : null);
```

- `pickFolder({ prompt?, defaultPath? })` resolves the folder's absolute path without a trailing
  slash (`/` stays `/`), or null when the user cancels.
  - A failed dialog rejects, as does a platform other than macOS (`ERR_FEATURE_UNAVAILABLE_ON_PLATFORM`).
  - A call while the panel is open gets that panel's answer.
- A `defaultPath` that is gone or relative is left out, so the panel opens at its default folder. NSH passes a
  path to AppKit unchecked and rejects a relative one.
- It picks on the machine the app runs on, so offer it for the local host only (`isLocalHost`).
- `folderPickerAvailable()` is true on macOS.
- `nsh test` cannot answer a `FileDialog`: `configureFolderPicker({ openFolder?, stat?, platform? })` stubs it and
  returns a restore function. Check the real panel on a Mac.

## Open in editor (`desktop/editors.ts`, `headers/editor-plan.ts`, `headers/editor-buttons.tsx`)

One icon button, Open in Zed, at the right of the session and folder headers, and the desktop targets under it (`hoorse:editor:openTarget`), launched from the app over NSH's `process`. Zed is the only editor: nothing detects editors or remembers a preferred one, and a launch says whether Zed is there.

- The button (`FolderEditorButtons`, `{ hostId, cwd, activeFile? }`): importing the shell registers it as
  `WorkspaceHeaderEditorSlot`'s default, so the session header (`src/features/session/header.tsx`) shows it
  with no feature code.
  - `HeaderToggleButton` (28 pt, `IconButton` large) with the `code` icon (the Ink & Signal `#i-code` chevrons, a
    custom mark in `ui/icons`), before the panel actions.
  - Label (tooltip and accessible name): "Open in Zed"; tooltip below, after 300 ms, no shortcut. Test ids
    `folder-editor-buttons`, `folder-open-in-zed`.
  - The file: on a session's header the active side panel file tab; on the folder screen's header
    (`session: null`) only while the side panel has the focus. It opens at `lineStart`.
  - Disabled while a launch is pending; a failure toasts its message, else "Couldn't open the editor".
  - Shown only on the desktop app (`hasDesktopOpenBridge()`: `isMacOS` with windows, not a browser, phone or
    tablet), for an absolute folder, on this Mac's own host (`isLocalHost`) or a remote host with an SSH
    address (`ShellHosts.sshHost`). A host with no SSH address gets none.
- The plan (`planEditorOpen`, `resolveFolderFilePaths`): `{ editorId: "zed", workspacePath, filePath?, line?,
  sshHost? }`; null for a remote host without an SSH address, or a `directoryPath` outside the folder.
  `sshHostForRoutes(routes)` is the hostname of a host's first saved address that isn't loopback (a
  hostname or IPv4; `~/.ssh/config` maps the user, port and key).
- Folder rows: `directoryEditorOpener(scope)` gives `(directoryPath) => void`, or null where the button wouldn't
  show; the files feature offers "Open in Zed" on a folder row with it (toast "Couldn't open folder"), and the
  file link menu (timeline) offers it on a file link.
- Launch (`openDesktopTarget(input)`), the registry and targets:
  - Local: `~` expanded; the folder and file must be absolute and exist (a path outside the fs grants counts as
    present). `zed <folder> [<file>[:<line>[:<col>]]]`.
  - SSH: `zed ssh://<host>/<folder> [ssh://<host>/<file>[:<line>[:<col>]]]` (each path segment
    `encodeURIComponent`-ed). The host must be a hostname or IPv4 that doesn't read as hex-encoded JSON; paths
    must be absolute with no `~`, `.`, `..`, empty segments, control characters or `:`.
  - Ways, in order (`launchEditor`, launch-tool.ts): `zed`, then `zed` at each absolute directory of the login
    shell's PATH, then `/Applications/Zed.app/Contents/MacOS/cli` and the same tool under `~/Applications`, then
    LaunchServices: `open -b dev.zed.Zed` with the folder and file paths (no line: LaunchServices carries paths
    only), or over SSH one link: `zed://ssh/<host>/<folder> [zed://ssh/<host>/<file>[:<line>[:<col>]]]`. Only a
    missing command (ENOENT) or one this runtime may not run (ERR_ACCESS_DENIED) falls through; `open` exiting
    non-zero, or missing, means Zed isn't there; a still-running `open` at the 10 s deadline counts as started.
    With every way failed it rejects "Zed isn't installed".
  - The editor starts detached (`process.spawn`, or the system launcher's execFile, below); the launch
    resolves once it has started.
  - `FINDER_TARGET` (`finder`) only reveals (`open -R`), never over SSH. Reveal in Finder in the file
    menus stays on the desktop file bridge (`revealPathInFinder`).
  - `configureDesktopEditors({ available?, home?, pathExists?, spawnDetached?, runToExit?, revealPath? })`
    stubs the runtime in tests and returns a restore function. Stubbing `spawnDetached` without
    `runToExit` also stubs LaunchServices as missing, so a test never runs the real `open -b` (which would
    start the editor on the machine running the tests).
- NSH gaps:
 - nsh.json `process.execute` grants `zed` and the /Applications Zed tool by exact name or
    path, and a child gets only the host's environment: a Finder-launched Mac app has no login shell
    PATH, and no grant can name the user's home or a PATH directory. The Mac app's local-daemon system
    therefore registers a system launcher (`configureDesktopEditorLauncher`, local-daemon-native.ts):
    `ensureEnv` resolves the login shell's environment (the same cache the daemon controller uses),
    and launches run through its execFile with that environment, so the PATH candidates and the
    `~/Applications` tool run with the login shell's environment. Without the launcher (no local-daemon system) those
    candidates are denied and skipped, and LaunchServices is the fallback.
## Settings

- Device settings, `AppSettings` minus appearance:
 - Fields: usage. sidebarNavItems,
    sidebarFooterItems (Settings › Sidebar) and terminalScrollbackLines are gone; a saved
    value is dropped on the next save. The General keys (sendBehavior, sendShortcut, autoExpandReasoning, chatDisplay, chatOutlineEnabled) and the sidebar's display keys (workspaceTitleSource, sidebarWorkspaceTrailing, sidebarRowItems) are gone too: their values are fixed, and a stored record that still has them is ignored on load and dropped on the next save.
  - Read them with `deviceSettings()` (reactive).
  - `updateDeviceSettings(patch | fn)` applies a change at once, validates it and saves it.
  - Appearance (theme, font sizes) belongs to `src/ui/appearance`.
- Pages: `registerSettingsPage({ id, label, icon, scope: "device" | "host", keywords, render })`.
 - The defaults are SETTINGS_NAVIGATION (This device: Saved hosts,
    Appearance, Shortcuts, Notifications, Logs, About) and HOST_NAVIGATION (Host: Projects, Agents, Models, MCP servers, Devices). Sidebar is gone; About is its own
    page again. Devices' icon is `monitor-smartphone` (MonitorSmartphone).
  - Registering an existing id replaces it: features add `render`.
  - Lookups: `settingsPages(scope)`, `settingsPage(id, hostId?)`, `allSettingsPages()`.
  - Routes: `{ kind: "settings", page, hostId? }`; a saved host's page under This device is
    `{ page: "hosts", hostId }`.
  - Old pages open where they moved (`normalizeSettingsRoute`, MERGED_SETTINGS_SECTION_SLUGS):
    `general`, `chat` and `terminal` → Saved hosts, `sidebar` → Appearance, a host's `connections`, `host` and `accounts` → its Saved hosts page. `navigate` and `parseRoute` apply it.

## Storage (NSH `Storage`, JSON)

| Key | What |
|---|---|
| `@hoorse:app/panel-state` | `{ agentListOpen, focusModeEnabled, sidebarWidth }` |
| `@hoorse:app/last-route` | the last restorable `Route` |
| `@hoorse:app/side-panel` | `{ version: 1, width, panels: { "<hostId>\u0000<folder>": FolderSidePanel } }`; tabs carry their `state`, and panels their `fixedTabStates`. A malformed record (one folder's panel included) or text that isn't JSON is discarded whole and the key removed (`src/app/panels/saved-panels.test.tsx`) |
| `@hoorse:app/device-settings` | `DeviceSettings` |
| `@hoorse:sidebar-callout-dismissals` | the dismissed callouts' `dismissalKey`s (`string[]`) |

## Tests

- `nsh test App.test.tsx` runs headless against the fixture entry:
  - the window renders;
  - startup and last-route restore;
  - sidebar collapse and expand from the toggle and ⌃B, with persistence;
  - width clamp;
  - route switching to settings via ⌘, and Escape;
  - shortcuts firing actions (⌘L, ⇧⌘G, ⇧⌘F);
  - closing and reopening the window.
- `nsh test src/app/mobile.test.tsx`: the compact and touch shell at the packages/app/docs/mobile.md sizes
  (Android 412×915, iPad 834×1194 and 1194×834, Split View 375×1194): the compact header, the drawer
  (menu button, pans, Android Back, a route closing it), Split View switching, the side panel sheet,
  the launch cover, iOS visibility, and nothing of it on the Mac; a narrow Mac window's compact header keeping
  the traffic lights' 78 pt inset.
- `nsh test src/app/back.test.tsx` and `nsh test src/app/layout/mobile-panels.test.ts`: the Android Back chain
  (a root list leaves through `leaveApp`, a user-opened list closes first, a newer listener takes the press, a
  non-session root leaves) and the root mark; the fixture counts the moves as `leaves:N`.
- Unit tests: `src/app/downloads.test.ts` (a free name in the folder, too large and short reads
  refused, write-then-share; an in-memory `fs`), `src/app/layout/horizontal-scroll.test.ts` (the open swipe's
  scroller registry), `src/app/panels/tab-kinds-presentation.test.tsx` (`tabUnread`, `tabStatus`) and
  `src/app/panels/session-tabs.test.tsx` (`openSessionInSidePanel`).
- `nsh test --target web src/app/shell.screenshots.test.tsx` checks the geometry by layout and saves
  `artifacts/app/*.png` from a headless Chrome. Run headless, it checks only the geometry.
- `nsh test src/app/web.test.tsx` uses `testing/web-app.tsx` (fixture app plus a probe), opened as a
  browser (`platform: "web"`). It checks the window's layout in the page, the page's lifecycle
  standing in for the window's visibility and focus, and no folder picker.
- `nsh test src/app/button-variants.test.tsx` checks Welcome's `tile-primary` action and
  BackHeader's `bare` back button (`testing/back-header-app.tsx`). It checks the geometry, fill, label
  type and accessibility measured on the shell's own markup before the swap, and a press on each.
  Text widths are the platform's, so labels are checked by their position against the glyph. With
  `--target web` it saves `artifacts/app/button-*.png`.
- `nsh test src/app/extensions.test.tsx` uses `testing/extensions-app.tsx` (fixture app plus probes):
  - modifier keys and the badge timing;
  - the overlay layer;
  - the close guard (`beforeClose`, via ⌘W, asking in the system alert; no Unsaved changes prompt);
  - a new route with a folder restored at launch.
- `nsh test src/app/platform-hooks.test.tsx` uses `testing/platform-hooks-app.tsx`:
  - quit participants (no question, both cleanups);
  - a service kept across a window close;
  - activity under `setLifecycle`;
  - the default shortcuts, with an earlier version's saved custom keys ignored;
  - `addSidePanelTabs`;
  - session action errors (a toast, then a surface);
  - `PageLayout corners`.
- `nsh test src/app/cross-feature.test.tsx` uses `testing/cross-feature-app.tsx`:
  - per-tab state, typed, saved and restored, including a corrupt save and the fixed tabs';
  - Reveal in Files;
  - Add to chat before and after a handler is registered.

  `nsh test src/app/feature-commands.test.ts` checks the path rule and command dispatch.
- `nsh test src/app/escape.test.tsx` uses `testing/escape-app.tsx`: `dev/FixtureApp.tsx` (every
  feature) plus probes. It checks:
  - Escape closes a ui Menu, Popover and Dialog on a session and on Settings;
  - Settings closes only on the Escape after that;
  - a screen's own Escape binding keeps the key when the shell re-binds.

  Run it with `--target macos` too.
- `nsh test src/app/answer-elsewhere.test.tsx` uses `testing/answer-elsewhere-app.tsx` (every feature on the fixture
  Core): a question answered on another device closes its card on screen and its row leaves Needs You.
- `nsh test src/app/keyboard-ownership.test.tsx` uses `testing/keyboard-ownership-app.tsx`:
  - a modal claim blocks ⌘, except when it allows `settings.toggle`;
  - a focus region's ⌘A fires only while the focus is inside it.
- `nsh test src/app/workspace.test.tsx` uses `testing/workspace-app.tsx`. It checks:
  - the side panel toggle's owner (header or column), with focus mode;
  - the header's editor slot;
  - `HostUnreachable`'s Retry and Manage host;
  - path links to a file at its lines, a folder in Files, and a folder outside;
  - a session, new or folder route's focus retrying its failed host (other routes don't);
  - `useSidePanelSuppressed` hiding the column and its toggles while the panel stays open;
  - `FocusModeHeader` swapping to the exit bar and back.

  `nsh test src/app/path-links.test.ts` checks how paths resolve.
- `nsh test src/app/pane-focus.test.tsx` uses `testing/pane-focus-app.tsx`, with a probe chat screen and
  panel tabs that bind ⌘F through `usePaneFocus`. ⌘F follows presses in either pane and a press on a
  control; the chat takes it back on hide, on closing the selected tab and in focus mode, a column
  hidden with the focus takes it back when it shows again, and a `focusOnOpen` tab takes it as it
  opens. The keyboard handoff to the composer is not covered (headless taps fire no focus events).
  The first test taps plain content (`app.touch`, headless only). The second presses controls only,
  so it also runs with `--target macos`. `data-demand.test.tsx` is headless only (`setLifecycle`).
- `nsh test src/app/data-demand.test.tsx` uses `testing/data-demand-app.tsx`. Readers pause in the
  background, `actively` ones also while inactive, and both resume on return. It also checks
  `when`, unmounting and `rememberLastRoute`. `navigation/routes.test.ts` covers the route params.
- `nsh test src/app/desktop/folder-picker.test.ts` covers the folder picker over a stubbed `FileDialog`: its
  options, the trailing slash, a missing start folder, cancel, errors, platform, and a second call while the panel
  is open.
- `nsh test src/app/tab-state.test.tsx` (`testing/tab-state-app.tsx`) counts tab body mounts: writing a
  tab's state N times mounts it once, for the fixed Files tab and for a closable tab, and a panel never shown
  mounts none. Headless and `--target web`.
- `nsh test src/app/desktop/editors.test.ts` covers the desktop targets over a fake runtime (ED1's
  registry and desktop-open-targets tests): Zed's argv, local and over SSH, segment
  encoding, the command then the bundle tool, "isn't installed", a failed start not retried, the SSH
  address and path refusals, and Finder revealing only, never over SSH.
- `nsh test src/app/headers/editor-plan.test.ts` covers `planEditorOpen`, `sshHostForRoutes` and
  `resolveFolderFilePaths`.
- `nsh test src/app/editor-buttons.test.tsx` (`testing/editor-buttons-app.tsx`, launches stubbed and
  recorded) covers the header buttons:
  - geometry: one 28 pt button, labelled "Open in Zed" (tooltip too), and no other editor button in either header;
  - opening the folder, and the active file on the session header (the folder header only while the
    panel has the focus) at its line;
  - a remote host over SSH, and no buttons for a host with no SSH address;
  - the bundle tool after a missing command, and the "Zed isn't installed" toast.

  With `--target web` it saves `artifacts/app/editor-buttons.png`.
- `nsh test src/app/desktop/files.test.ts` checks the file bridge over a fake file system, and
  `nsh test src/app/navigation/routes.test.ts` the new route's path, parse and identity, and the
  moved Settings pages.

## Screenshots without windows

Screenshot tests run in a headless Chrome with `--target web`, so no window opens on the user's screen.
Don't use `--target macos` or `nsh run` unless asked.

```sh
nsh test --target web src/app/shell.screenshots.test.tsx # artifacts/app/*.png: the shell's geometry
```

Open the app with `platform: "macos"`, as the test does. The page is then in the desktop idiom at any
width. With `platform: "web"`, one `--target web` run had a `mod+b` press that didn't reach the shell's
keymap (not investigated).

In a browser (`windowless` in `window/windowless.ts`, `platform.os === "web"`, exported for features
that need to skip something there too) the shell runs like this:

- `AppWindow` renders the main window's content in the page, positioned absolutely at `windowSize()`,
  instead of in `<Window>`.
  - Inside `<Window>`, the page drew nothing for `dev/FixtureApp.tsx` once the sidebar, new-session,
    palette or usage feature was registered (any one alone), with no error logged. The shell alone did
    draw. The cause wasn't found.
  - The content is always open, with no Dock reopen listener. When the page loses the focus, the held
    modifiers are reset.
- No application menu.
- No quit listener: `onQuitRequest` participants never run. A listener would make the browser ask
  "Leave site?" when the page goes.
- `appVisible()` and `mainWindowFocused()` follow the page's lifecycle, since `windowState()` is null.
  Polling and host retries run as in a visible window.
- `folderPickerAvailable()` is false, so Add project has no Browse.
- Not guarded, as they only run on a press: Reveal in Finder and Open in default app reject, because a
  browser runs no processes.

How the page differs from the AppKit window:

- There are no traffic lights, window frame, rounded corners or shadow: the page is only the window's
  content. The 78 pt traffic-light inset stays (`topLeftObstruction()` reads the window as not full
  screen), so the layout matches the window's.
- The browser measures and draws the text (`measureText`), not Core Text. `font-sans` is `system-ui`
  (SF Pro in Chrome on a Mac) and `font-mono` is Menlo, so the faces match. Antialiasing and subpixel
  widths can differ, and with them the point where long text truncates.
- What the platform draws comes from the page instead of AppKit: text fields (their caret, selection and
  focus ring), scroll bars (the browser scrolls), alerts (NSH's page version), and the browser's context
  menu on a right click without `onContextMenu`. Their look can differ. Menus from `Menu.popup` on the web
  weren't checked.
- The window's minimum size isn't enforced: the viewport is `open`'s `width` and `height`.
- The run logs `warn web: Tokens(Tokens is not supported on this platform and is ignored` (not from
  `src/app`).

## Downloads (`downloads.ts`)

`downloadFile({ fileName, read, anchor? })` saves a host's file on this device (stores/download-store.ts, the
session read): `read(maxBytes)` is the caller's (Files passes Core's `host.files.read(cwd, path, maxBytes)`), and
the size it reports must match the bytes that arrived.

- the Mac asks where with the system's save dialog (NSH's `FileDialog.saveFile`), starting in ~/Downloads, before it
  reads anything, and toasts "Downloaded to ~/Downloads/<name>". The dialog asks before it replaces a file, and the
  app may write the path it answers without an `fs.write` entry in nsh.json;
- iOS and Android write under the data folder, then open the share sheet (nsh-extra `Share`, nsh.json
  `"share": true`; nsh-extra links on iOS and Android);
- the web has no download (`canDownloadFiles()` is false).

It resolves `{ kind: "saved" | "shared", path }`, `{ kind: "canceled" }`, or null after a failure, which it shows as an error toast. The
largest file is `MAX_DOWNLOAD_BYTES` (64 MiB, NSH `writeFile`'s single-write limit; no append exists, so larger
files are refused before writing); the read reports chunk progress to a progress toast (percent, speed, ETA).
Tests and dev
entries call `configureDownloads({ directory, saveFile, fs, share, mode })`: a headless run has no data folder and
`nsh test` can't answer a `FileDialog`, so a test passes its own `fs` and `saveFile`.

## Gaps

- The startup splash's shimmer: the logo is static (on iOS and Android the launch cover hides it).
- TODO(nsh): the iPadOS 26 window geometry (the vertical bar beside the window controls, the bottom
  bar clearance): `windowLayout()` reports none, so folder actions stay in the header.
- `KeyboardTranslateView` eases over the keyboard's duration with ease-out. TODO(nsh): no keyboard-driven animated value.
- TODO(nsh): a drag on the side panel sheet's tab row or body also closes it; it should close only from its
  handle and header (`enableContentPanningGesture={false}`). See src/ui/README.md, "Known gaps".
- Menu items with no NSH role or call: View › Force Reload, Toggle Developer Tools, Actual Size,
  Zoom In, Zoom Out (NSH has no content-zoom call; the system text size is its own). Services is
  added by NSH's macOS host to the app menu; Bring All to Front is the `window.bringAllToFront` action.
- Highlight timing: the handles' hover delays are transition delays. A test step settles them, so
  the 100 / 150 ms timing itself is untested.

## One window

The app has one window (`<Window id="main">`, nsh.json `capabilities.windows` `{ kinds: ["normal"], max: 1 }`); there is no File › New
Window (⇧⌘N) and no "Open in new window" in the project menu. Each module owns its state as a single instance: the router
(`navigation/router.ts`), the panel and side-panel stores, the toast store, the side-panel suppressions. Nothing
resolves a "current window".

- Closing the window leaves the app in the Dock. It comes back from the Dock (`Application.on("reopen")`), Window › Bring All to
  Front, a session link, a notification click or a folder opened with the app (`showMainWindow()`, then `navigate()`: `openRoute`).
  A folder opened before its host has loaded waits for it (`openFolderPath`).
- Extra windows open with restored placements (`nsh.window:window-N`). Every launch removes those keys but
  `nsh.window:main` (`AppWindow.tsx` `clearOtherWindowPlacements`), so a window id that no longer exists cannot reopen at an old
  display's position.
- `HoorseApp`'s `children` render in the window and unmount while it is closed.

Tests: `src/app/window/menu.test.ts` (no File menu, no `window.new`; Bring All to Front reopens), `App.test.tsx` (⇧⌘N opens
nothing, stale placements cleared, a session link brings the window back), `src/app/deep-link.test.ts`,
`src/app/folder-open.test.ts` and `src/features/system/local-daemon/editor-launcher.test.ts` (the real editor launcher over a fake
Mac). The `openFiles` listener has no headless trigger: it is checked in the packaged app.
