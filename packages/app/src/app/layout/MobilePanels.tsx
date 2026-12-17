// The compact layout's drawer: the sidebar over the session, the full window wide. Its
// position is one animated value, `openX`, 0 closed to the window's width open: the drawer sits at
// `openX - width`, the backdrop (the app's scrim, black at 52 %) fades in with it. A rightward pan on the session opens
// it, a leftward pan on the drawer closes it, both bound natively to `openX`; on release past a third
// of the width or faster than 500 pt/s the drag goes through, else it springs back. The commands
// (`showMobileAgentList`, the menu button, a session row) animate it in 220 ms.
import { Easing, View, computed, createAnimatedValue, effect, platform, signal, untracked, type JSX, type PanEvent } from "nsh";
import { BackHandler } from "nsh/mobile";
import { back, canGoBack, isStartupReplacement, keepsMobileDrawer, route } from "../navigation/router";
import { isCompact } from "../platform/form-factor";
import { leaveApp } from "../platform/leave-app";
import {
  MOBILE_PANEL_ANIMATION_MS,
  MOBILE_PANEL_EASING,
  MOBILE_PANEL_PAN_ACTIVATION,
  beginMobilePanelGesture,
  canBeginMobilePanelGesture,
  dismissMobileAgentList,
  finishMobilePanelGesture,
  isMobileDrawerHeld,
  isRootAgentListOpen,
  mobilePanel,
  mobilePanelDragLeaves,
  mobilePanelMoving,
  horizontalScrolledRight,
  mobilePanelOpenBlocked,
  noteMobilePanelMotion,
  openRootAgentList,
  reconcileMobilePanel,
  settledMobilePanel,
  showMobileAgent,
  type MobilePanelView,
} from "./mobile-panels";
import { chromeEnabled, panelState, setFocusMode, setSidebarOpen, sidebarPresentation, viewportWidth } from "./panel-state";
import { SHEET_BACKDROP_OPACITY } from "../../ui";

const EASING = Easing.bezier(...MOBILE_PANEL_EASING);

/** What Android's Back does in the shell now (reactive): the order is the chain in docs/mobile-panels.md. */
type AndroidBackAction = "leave" | "close-list" | "open-list" | "dock" | "history";

function androidBackAction(): AndroidBackAction {
  if (isCompact() && isRootAgentListOpen()) return "leave";
  if (isCompact() && (mobilePanel().target === "agent-list" || mobilePanelMoving())) return "close-list";
  if (route().kind === "session" && chromeEnabled()) {
    if (isCompact()) return "open-list";
    const panel = panelState();
    if (!panel.agentListOpen || panel.focusModeEnabled) return "dock";
  }
  return canGoBack() ? "history" : "leave";
}

/**
 * The main column with the drawer over it in the compact layout. `children` is the main column (it
 * takes the open pan, compact only, so it never remounts as the layout crosses 600 pt); `drawer` is
 * the sidebar's frame, rendered only while the layout is compact.
 */
export function MobilePanels(props: { children?: JSX.Element; drawer: () => JSX.Element }) {
  const openX = createAnimatedValue(untracked(mobilePanel).target === "agent-list" ? untracked(viewportWidth) : 0);
  // A selection made before this shell mounted (the cold-start reveal, a launch deep link) has
  // no revision change for the settle effect below to answer, so the settled panel would sit
  // on the initial "agent" forever with the drawer open: restate the target it was born on.
  if (untracked(mobilePanel).target === "agent-list") noteMobilePanelMotion({ moving: false, restedAt: "agent-list" });
  const width = () => Math.max(1, viewportWidth());
  // A motion's generation: a newer command or drag makes an older motion's end a no-op.
  let motion = 0;
  // The panel a drag in flight started from.
  const dragging = signal<MobilePanelView | null>(null);

  const settle = (target: MobilePanelView) => {
    const id = ++motion;
    noteMobilePanelMotion({ moving: true });
    const to = target === "agent-list" ? width() : 0;
    // A gesture release settles with the same timing as a command (withTiming, no velocity).
    void openX.timing(to, { duration: MOBILE_PANEL_ANIMATION_MS, easing: EASING }).then(() => {
      if (id === motion) noteMobilePanelMotion({ moving: false, restedAt: target });
    });
  };

  // Commands move the drawer to the selection (and a revision bump re-settles it).
  let lastRevision = untracked(mobilePanel).revision;
  effect(() => {
    const selection = mobilePanel();
    if (selection.revision === lastRevision) return;
    lastRevision = selection.revision;
    untracked(() => settle(selection.target));
  });

  // The window resized (rotation, Split View): an open drawer stays the full width.
  effect(() => {
    const w = width();
    untracked(() => {
      if (settledMobilePanel() === "agent-list" && !mobilePanelMoving()) openX.set(w);
    });
  });

  // Opening a route from the drawer (a session row, Settings) shows it: the drawer closes, unless a
  // switch holds it until the chat shows its rows (`holdMobileDrawerUntilShown`), or the archive exit
  // replaces the chat behind an open drawer (`keepsMobileDrawer`).
  let lastRoute = untracked(route);
  effect(() => {
    const next = route();
    const previous = lastRoute;
    if (next === previous) return;
    lastRoute = next;
    if (isStartupReplacement(previous, next) || keepsMobileDrawer(previous, next)) return;
    untracked(() => {
      if (isCompact() && mobilePanel().target === "agent-list" && !isMobileDrawerHeld()) showMobileAgent();
    });
  });

  // Only an overlay sidebar shows the drawer (`reconcileMobilePanel`).
  effect(() => reconcileMobilePanel(sidebarPresentation()));

  // Android Back, newest listener first: the app root's catch-all, registered first, runs last (root.tsx). On a
  // compact phone the session list Back opened from a chat is the root of Back, and its press leaves the app
  // (leaveApp, platform/leave-app.ts). A list the user opened, or one still
  // moving, closes first. On a session Back opens the list, the root of Back in the compact layout; from 600 pt up
  // the dock opens instead, leaving focus mode, unless it already shows.
  // Elsewhere Back goes back in the route history; at its root the press leaves the app.
  // The listener exists only while Back has something to do in the app: at its root NSH has no reason to keep a
  // Back callback in the window, and without one the system plays its back-to-home animation (root.tsx).
  // `backHasWork` is a computed, so the listener is not registered again (which would make it the newest) while Back
  // keeps having work. `cleanup` drops it with this instance, so a remount does not leave a stale one behind.
  if (platform.os === "android") {
    const backHasWork = computed(() => androidBackAction() !== "leave");
    effect(() => {
      if (!backHasWork()) return;
      return BackHandler.on("press", () => {
        switch (androidBackAction()) {
          case "leave":
            void leaveApp();
            return true;
          case "close-list":
            dismissMobileAgentList();
            return true;
          case "open-list":
            openRootAgentList();
            return true;
          case "dock":
            setFocusMode(false);
            setSidebarOpen(true);
            return true;
          case "history":
            return back();
        }
      });
    });
  }

  const onPanEnd = (origin: MobilePanelView) => (e: PanEvent) => {
    dragging.set(null);
    const direction = origin === "agent" ? 1 : -1;
    const leaves =
      !e.cancelled &&
      mobilePanelDragLeaves({ translationX: e.translation.x, velocityX: e.velocity.x, direction, width: width() });
    const result = finishMobilePanelGesture(leaves ? (origin === "agent" ? "agent-list" : "agent") : origin);
    if (result.committed) lastRevision = mobilePanel().revision;
    settle(result.target);
  };
  const onPanStart = (origin: MobilePanelView) => () => {
    motion++;
    dragging.set(origin);
    beginMobilePanelGesture();
  };

  // A pan stays bound through its own drag (its start makes `canBegin…` false until it ends).
  const canOpen = () =>
    dragging() === "agent" ||
    (isCompact() && sidebarPresentation() === "overlay" && canBeginMobilePanelGesture("agent") && !mobilePanelOpenBlocked() && !horizontalScrolledRight());
  const canClose = () => dragging() === "agent-list" || canBeginMobilePanelGesture("agent-list");
  const overlayLive = () => mobilePanel().target === "agent-list" || settledMobilePanel() === "agent-list" || mobilePanelMoving();

  return (
    <View class="min-h-0 flex-1" testID="mobile-panels">
      <View
        class="flex-1"
        panActivation={MOBILE_PANEL_PAN_ACTIVATION.open}
        pan={canOpen() ? { x: openX } : undefined}
        onPanStart={canOpen() ? onPanStart("agent") : undefined}
        onPanEnd={canOpen() ? onPanEnd("agent") : undefined}
        accessibilityElementsHidden={settledMobilePanel() === "agent-list"}
        testID="mobile-panel-agent"
      >
        {props.children}
      </View>
      <If when={isCompact() && sidebarPresentation() === "overlay"}>
        <View
          class="absolute inset-0"
          style={{ pointerEvents: overlayLive() ? "auto" : "none" }}
          testID="mobile-panel-overlay"
        >
          <View
            class="absolute inset-0 bg-palette-black"
            style={{
              opacity: openX.interpolate({
                inputRange: [0, width()],
                outputRange: [0, SHEET_BACKDROP_OPACITY],
                extrapolate: "clamp",
              }),
            }}
            onPress={() => dismissMobileAgentList()}
            testID="mobile-panel-backdrop"
          />
          <View
            class="absolute inset-y-0 left-0 w-full"
            panActivation={MOBILE_PANEL_PAN_ACTIVATION.close}
            pan={canClose() ? { x: openX } : undefined}
            onPanStart={canClose() ? onPanStart("agent-list") : undefined}
            onPanEnd={canClose() ? onPanEnd("agent-list") : undefined}
            style={{
              translate: [
                openX.interpolate({ inputRange: [0, width()], outputRange: [-width(), 0], extrapolate: "clamp" }),
                0,
              ],
              opacity: overlayLive() ? 1 : 0,
            }}
            accessibilityElementsHidden={settledMobilePanel() !== "agent-list" && !mobilePanelMoving()}
            testID="mobile-panel-agent-list"
          >
            {props.drawer()}
          </View>
        </View>
      </If>
    </View>
  );
}
