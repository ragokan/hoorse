// The app's window: 1200×800, hidden title bar with the traffic lights 16 in and down in its first pane (centred on the
// 44 pt header row), placement kept across launches. There is one window. Closing it leaves
// the app running in the Dock (`window-all-closed` does not quit on macOS); the Dock icon or Finder
// (`Application.on("reopen")`), Window › Bring All to Front, a session link and a notification
// click bring it back (`showMainWindow`).
// In a browser (`windowless`, `nsh test --target web`) there is no window: the content fills the page.
import { cleanup, effect, lifecycle, signal, Storage, View, windowSize, type JSX } from "nsh";
import { Application, Window } from "nsh/desktop";
import { loadPanelState } from "../layout/panel-state";
import { PANE_GAP } from "../layout/panes";
import { resetModifierKeys } from "../input/modifiers";
import { retryHostsOnRouteFocus } from "../navigation/host-retry";
import { persistLastRoute } from "../navigation/router";
import { installSidePanelRouteEffects } from "../panels/active";
import { loadSidePanels } from "../panels/side-panel-store";
import { desktopWindows, windowless } from "./windowless";
import { APP_NAME, WINDOW_CONTROLS_OFFSET, WINDOW_DEFAULT_SIZE, WINDOW_MIN_SIZE } from "../constants";

export const MAIN_WINDOW_ID = "main";

const mainOpen = signal(true);

/** The window is open (reactive). */
export const mainWindowOpen = (): boolean => mainOpen();

export function setMainWindowOpen(open: boolean): void {
  mainOpen.set(open);
}

/** Opens the window again after it was closed (focusing it is the platform's). */
export function showMainWindow(): void {
  setMainWindowOpen(true);
}

/** NSH keeps a window's placement in Storage under `nsh.window:<id>` (`restoreBounds`). */
const PLACEMENT_PREFIX = "nsh.window:";

/**
 * The app had more windows once (File › New Window); their kept placements would otherwise stay in
 * Storage for good. Removes every one but the window's own, on each launch.
 */
async function clearOtherWindowPlacements(): Promise<void> {
  for (const key of await Storage.keys()) {
    if (key.startsWith(PLACEMENT_PREFIX) && key !== PLACEMENT_PREFIX + MAIN_WINDOW_ID) await Storage.removeItem(key).catch(() => {});
  }
}

/**
 * The window's content: installs the effects over the shell state (the side-panel route handoff,
 * host retry on route focus, the last route's saving, the saved stores). They go with the window
 * and come back when it reopens. The content is made once, here in the body, as the context
 * provider that stood here did. As an expression child (`{props.children}`, untracked or not) it
 * is a memo, and at a tablet's width, where the docked sidebar registers its actions while the
 * content is made, that memo made it again on every commit and nothing drew.
 */
function WindowContent(props: { children?: JSX.Element }) {
  installSidePanelRouteEffects();
  retryHostsOnRouteFocus();
  void loadPanelState();
  void loadSidePanels();
  persistLastRoute();
  const content = props.children;
  return <>{content}</>;
}

export function AppWindow(props: { children?: JSX.Element }) {
  if (windowless) {
    return (
      <PageWindow>
        <WindowContent>{props.children}</WindowContent>
      </PageWindow>
    );
  }
  cleanup(Application.on("reopen", showMainWindow));
  if (desktopWindows) void clearOtherWindowPlacements().catch(() => {});
  return (
    <Window
      id={MAIN_WINDOW_ID}
      title={APP_NAME}
      defaultSize={WINDOW_DEFAULT_SIZE}
      minSize={WINDOW_MIN_SIZE}
      titleBar={{ style: "hidden", controlsOffset: { x: WINDOW_CONTROLS_OFFSET.x + PANE_GAP, y: WINDOW_CONTROLS_OFFSET.y + PANE_GAP } }}
      restoreBounds
      open={mainOpen()}
      onOpenChange={(e) => setMainWindowOpen(e.open)}
      onFocusChange={(e) => {
        // A release in another app never arrives: forget what was held.
        if (!e.focused) resetModifierKeys();
      }}
    >
      <WindowContent>{props.children}</WindowContent>
    </Window>
  );
}

/**
 * The window's content where there are no windows (a browser): over the page at the viewport's
 * size, always open. The page losing the focus forgets the held modifiers, as the window's blur does.
 */
function PageWindow(props: { children?: JSX.Element }) {
  effect(() => {
    if (lifecycle() !== "active") resetModifierKeys();
  });
  return (
    <View class="absolute left-0 top-0" style={{ width: windowSize().width, height: windowSize().height }}>
      {props.children}
    </View>
  );
}
