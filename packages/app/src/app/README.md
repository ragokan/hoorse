# src/app: the shell

The window and its three columns, the routes, the actions (keymap and menu), the side panel's tabs, the settings
pages and this device's settings. Features plug in through the registries below and never edit `src/app`. Import
from the barrel, `src/app`.

`HoorseApp` (`root.tsx`) provides the Core, starts the shell's services once and draws the window. Its comments and
each file's header say how a part works. The rules a feature has to follow are in the docs:

| Subject | Where |
|---|---|
| Phone and tablet layout, breakpoints, safe areas | [mobile](../../docs/mobile.md), [mobile panels](../../../../docs/mobile-panels.md) |
| Side panel: scope, column or sheet, tabs, closing, retention | [side panel](../../../../docs/side-panel.md) |
| Keys, focus scopes, overlays | [keyboard shortcuts](../../../../docs/keyboard-shortcuts.md) |
| Running without a window | [Browser runs](#browser-runs) |

## Registering

Call these from the feature's register function. Each returns a remover. The newest registration shows, except for
services and overlays, which all run.

| To add | Call |
|---|---|
| A screen for a route kind | `registerScreen(kind, Screen)` |
| A command with a key, a menu item or a Command Center row | `registerAction` (its keys and titles are in `actions/defaults.ts`) |
| A tab in the side panel | `registerPanelTabKind` |
| A settings page's content | `registerSettingsPage` |
| Content in the sidebar, the tab row or a header | a slot's `register` (`layout/slots.tsx`) |
| A dialog or popover that must work while the sidebar is hidden | `registerOverlay` |
| Work that goes on while the window is closed (notifications, the Dock badge) | `registerService` |
| Work to finish before the app quits | `onQuitRequest` |
| An answer to another feature's request | `command.handle` ([Commands between features](#commands-between-features)) |

## Rules

- **There is one window.** The router, the panel stores and the toasts are single instances, so nothing resolves a
  "current window". Closing the window leaves the app in the Dock; `HoorseApp`'s children unmount until it is back.
- **Ask `platform/form-factor.ts` for the platform**, never `process.platform`. That names the machine the runtime runs
  on, which is a Mac in every headless test, so a run that plays Android would still offer Finder.
- **Read `isCompact()` inside JSX or an `If`.** A component body runs once, so an early return would not swap when an
  iPad enters Split View.
- **A covered page stays mounted.** Settings opens over the page below it. That page keeps its actions, switched off
  until it shows (`usePageShown()`).
- **Read data only while someone sees it**: `retainWhileAppDataActive`, `pollWhileAppDataActive` or `useRetainedRead`
  (`window/data-demand.ts`, `layout/retained-panel.tsx`). Add `actively` for what may also stop behind another app.
- **Open a tab with `openInSidePanel`, close it with `requestCloseSidePanelTab`.** The second asks the kind's
  `beforeClose`; `closeSidePanelTabs` asks nobody and is for clean-ups.
- **Run a session's action with `runSessionAction`**, so one runs at a time and its failure shows by the composer, or in a
  toast when no screen shows that session.
- **The desktop calls are for this Mac's own host** (`isLocalHost`): Finder, the default app and the folder picker act
  on the machine the app runs on. Open in Zed also takes a remote host with an SSH address.

## Keyboard state

`modifierKeys()` and `shortcutBadgesVisible()` (Command held for 150 ms) come from the main window's root view, because
NSH has no app-wide modifier state (`input/modifiers.ts`). A native text input keeps its key events: while the composer
has the focus and the pointer is outside the window, a held Command goes unseen.

## Overlay keys and focus regions

In NSH a key binding that fires takes the key before a dialog's own Escape does, and the newest binding of a key wins.
Without a claim, Settings' Escape would close Settings under an open dialog (`input/overlay-keys.tsx`).

- Dialogs from `registerOverlay` and `HoorseApp`'s children are covered. A dialog a page declares needs
  `<OverlayFocusScope>` around it, or `useOverlayKeys(() => open(), { modal: true })`, which also stops ⌘N from leaving
  the page behind it. The `Dialog` in `src/ui` can't claim for you: `src/ui` does not import `src/app`.
- A screen's own Escape stands down while `overlayOwnsKey("escape")` holds.
- A list that owns ⌘A uses a focus region (`input/focus-region.tsx`). On macOS a click leaves the focus where it was, so
  a row's press calls `region.focus()`. Mount the region before the screen's fields take the focus: NSH does not say
  which view has it.
- The chat and the side panel each bind ⌘F only while `usePaneFocus().interactive()` (`panels/pane-focus.tsx`).

## Commands between features

A path in the transcript asks Files to show it; Files asks the composer to take a file. These carry a payload and have
no key, so they are not actions. `feature-commands.ts` defines each one with the call the asking side makes, and the
feature that does the work registers the handler. Offer the menu item only while `command.available()`, or
`canAddToChat(scope)` for Add to chat, which also needs a session on screen. Paths are relative to the folder.

## Browser runs

Screenshot tests run in a headless Chrome (`nsh test --target web …`), so no window opens on the user's screen.
`AppWindow` then draws the window's content in the page (`window/windowless.ts`).

- Open the app with `platform: "macos"`, so the page keeps the desktop layout at any width.
- Content inside `<Window>` drew nothing in a browser once a feature was registered, with no error. The cause wasn't
  found; it is why the content is drawn beside it.
- There is no window frame, menu or quit request, and `appVisible()` follows the page. The browser draws the text, the
  fields and the scroll bars, so where long text truncates can differ from the Mac.
- `nsh test` can't answer a system dialog: `configureFolderPicker`, `configureDownloads` and `configureDesktopEditors`
  stand in for them.

## NSH gaps

- NSH can't hold the system's launch screen, so a cover that looks the same stays over the app until the first screen is
  ready (`platform/launch.tsx`).
- Inside a page `env(safe-area-inset-*)` is the page's own insets. A headless run reports none, so a page's top inset
  reads 0 there.
- Android has no orientation key in nsh.json, so the shell is one page of a `NavStack` that asks for portrait.
- `windowLayout()` reports neither the iPadOS 26 window controls nor the bottom bar's clearance.
- NSH has no animated value that follows the keyboard, so `KeyboardTranslateView` eases over the keyboard's duration.
- A drag on the side panel sheet's tab row or body also closes it.
- The View menu has no zoom, Force Reload or developer tools: NSH has no call for them.
- Folders opened with the app (`openFiles`) can't be triggered in a headless run. Check them in the packaged app.