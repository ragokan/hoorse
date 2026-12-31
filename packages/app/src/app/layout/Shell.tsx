// The window's three columns: the sidebar (resizable, collapsible, persisted), the main column (the
// route's screen) and the side panel column (resizable, per folder). Collapsing either column is
// instant, so there is no motion.
import { View, type JSX } from "nsh";
import { ResizablePanel, ResizablePanelGroup } from "nsh/base";
import { cx, ToastHost } from "../../ui";
import {
  COMPACT_PHONE_HEADER_HEIGHT,
  DESKTOP_TRAFFIC_LIGHT_WIDTH,
  HEADER_INNER_HEIGHT,
  HEADER_INNER_HEIGHT_MOBILE,
  MAX_SIDEBAR_WIDTH,
  MIN_DESKTOP_CENTER_WIDTH,
  MIN_SIDEBAR_WIDTH,
  SIDE_PANEL_CHAT_MIN_WIDTH,
  SIDE_PANEL_COLUMN_MIN_WINDOW_WIDTH,
  SIDE_PANEL_MIN_WIDTH,
} from "../constants";
import { compactHeaderTopPadding, SidebarToggleButton } from "../headers";
import { MainSlot } from "../navigation/screens";
import { activeSidePanelScope, sidePanelColumnVisible } from "../panels/active";
import { PaneFocusArea } from "../panels/pane-focus";
import { SidePanelColumn } from "../panels/SidePanelColumn";
import { SidePanelSheet } from "../panels/SidePanelSheet";
import { setSidePanelWidth, shownSidePanelWidth } from "../panels/side-panel-store";
import { sidebarOwnsTopLeft, sidebarToggleOwner, topLeftObstruction } from "../window/chrome";
import { setSidebarWidth, setViewportWidth, sidebarActive, sidebarDocked, sidebarWidth, viewportWidth } from "./panel-state";
import { mobilePanel } from "./mobile-panels";
import { composerLaneHeight, sidebarFooterHeight } from "./bottom-clearance";
import { RetainedPanelActivity } from "./retained-panel";
import { MobilePanels } from "./MobilePanels";
import { isCompact, isNative } from "../platform/form-factor";
import { safeInset, safeInsets } from "../platform/safe-area";
import { LaunchCover } from "../platform/launch";
import { desktopDivisionLayout, WindowLayoutDivisionGap } from "../platform/window-layout";
import { PANE_GAP, paneClass, panesShown, shellClass, shellSides } from "./panes";
import { OverlayFocusScope } from "../input/overlay-keys";
import { OverlayLayer, SidebarSlot } from "./slots";

/**
 * NSH's split handle takes its own point between two panels (nsh-base `ResizablePanelGroup`: a desktop group
 * that shows handles lays its panels `HANDLE_SIZE`, 1 pt, apart and draws the handle's line in that gap). The
 * columns are 304 and 400 wide *including* their 1 px border (sidebar `border-right`, side panel
 * `border-left`), and the next column starts right after it. The border is the gap: the group's `bg-border` shows
 * through it, the handle's line over it is transparent until the hover (a highlight over the
 * border), and each panel is a point less than the width the column has, so the columns' edges are:
 * sidebar 0..304 (border at 303), main from 304, side panel from 800 of 1200 (border at 800).
 * As panes (panes.ts) the point is part of the gap: the group draws nothing in it and the panes stand off it.
 */
const HANDLE_POINT = 1;

/**
 * The handles' highlights. They show on a timer after the pointer rests on the handle
 * and hide at once when it leaves; here the indicator's colour snaps (duration 0) after a
 * hover delay and back with none. Tailwind classes are static, so the delays are written out:
 * 100 ms on the sidebar and 150 ms on the side panel.
 *
 * Sidebar (`clipped`): a 1 pt line of foreground at 25% over the sidebar's
 * own right border (the strip is `right: -1`, 6 wide, the line 5 in), hover only: the gap, over the group's border.
 * Side panel: a 3 pt accent bar from 1 pt before the boundary (`left: -1`), centered on the
 * 1 pt gap (the border), at once while pressed or dragged.
 */
const SIDEBAR_HANDLE_CLASS =
  "bg-transparent transition-colors duration-0 delay-0 group-hover:bg-foreground/25 group-hover:delay-100";
const SIDE_PANEL_HANDLE_CLASS =
  "w-[3px] bg-transparent transition-colors duration-0 delay-0 group-hover:bg-accent group-hover:delay-150 group-active:bg-accent group-active:delay-0";

/**
 * The sidebar column: `surface-sidebar`, a pane of its own (panes.ts) or with a right `border` (the handle's gap
 * beside it, see HANDLE_POINT; the drawer has neither), its chrome row under the traffic lights with the sidebar toggle at its right end (the mockup's
  * `.sb-top`: 12 pt in).
  * It keeps clear of the top and bottom safe areas; the left one the shell's surface pads from 600 pt up
  * (WindowLayoutSurface; resolveDesktopSidebarInsetLeft is 0 docked). As the compact drawer it spans
  * the window.
  */
function SidebarFrame(props: { drawer?: boolean }) {
  return (
    <View
      class={cx("min-h-0 flex-1 bg-surface-sidebar", !props.drawer && paneClass())}
      style={{
        paddingTop: safeInset("top"),
        paddingBottom: safeInset("bottom"),
      }}
      testID={props.drawer ? "sidebar-drawer-frame" : "sidebar-frame"}
    >
      <If when={sidebarOwnsTopLeft()}>
        <View
          desktop={{ windowDrag: true }}
          class="shrink-0 flex-row items-center justify-end border-b border-transparent px-3"
          style={{ height: HEADER_INNER_HEIGHT }}
          testID="sidebar-chrome-row"
        >
          <SidebarToggleButton />
        </View>
      </If>
      <View class="min-h-0 flex-1">
        {/* The panel's activity follows the sidebar showing. */}
        <RetainedPanelActivity active={sidebarActive()}>
          <SidebarSlot.Outlet />
        </RetainedPanelActivity>
      </View>
    </View>
  );
}

/**
 * The sidebar toggle beside the traffic lights while the sidebar is closed:
 * absolute at the top-left of the window's first pane, 1 pt down, a 44 pt row padded past the lights (78 + 12), the 28 pt button
 * pulled 8 pt left. Shown while the window owns the toggle (the route has a sidebar, the lights show), the layout
 * isn't compact (a compact header draws its own hamburger there) and no docked sidebar holds the corner (its chrome
 * row has the toggle then).
 */
function WindowSidebarMenuToggle() {
  return (
    <If when={!isCompact() && sidebarToggleOwner() === "window" && !sidebarOwnsTopLeft()}>
      <View
        class="absolute z-20 flex-row items-center border-b border-transparent"
        style={{
          left: panesShown() ? PANE_GAP : 0,
          top: (panesShown() ? PANE_GAP : 0) + 1,
          height: HEADER_INNER_HEIGHT,
          paddingLeft: (topLeftObstruction()?.width ?? DESKTOP_TRAFFIC_LIGHT_WIDTH) + 12,
          paddingRight: 12,
          pointerEvents: "box-none",
        }}
        testID="window-sidebar-toggle"
      >
        <SidebarToggleButton class="-ml-2" />
      </View>
    </If>
  );
}

/** The main column's width, which the side panel column shares with the chat. */
const folderWidth = () => viewportWidth() - (sidebarDocked() ? sidebarWidth() : 0);

/** The window's content: the three columns, the window's sidebar toggle and the overlay slot. */
export function AppShell(props: { children?: JSX.Element }) {
  return (
    <View
      class={cx("flex-1", panesShown() ? "bg-surface-shell" : "bg-surface-sidebar")}
      // WindowLayoutSurface: from 600 pt up the shell consumes the left and right safe areas once (an
      // iPad or a phone-sized tablet in landscape); compact screens pad their own headers.
      style={{
        paddingLeft: isCompact() ? 0 : safeInset("left"),
        paddingRight: isCompact() ? 0 : safeInset("right"),
      }}
      onLayout={(e) => setViewportWidth(e.bounds.size.width - shellSides())}
      testID="app-shell"
    >
      <View class={cx("min-h-0 flex-1", shellClass())}>
      <ResizablePanelGroup
        // The gap is the sidebar's border; between panes and over a fold (WindowLayoutDivisionGap) there is none.
        class={panesShown() || desktopDivisionLayout() ? "flex-1" : "flex-1 bg-border"}
        handleClass={SIDEBAR_HANDLE_CLASS}
        handleAccessibilityLabel="Resize sidebar"
        onResize={(e) => {
          if (sidebarDocked() && e.sizes.length === 2) setSidebarWidth(e.sizes[0]! + HANDLE_POINT);
        }}
      >
        <ResizablePanel
          size={(desktopDivisionLayout()?.sidebarWidth ?? sidebarWidth()) - HANDLE_POINT}
          minSize={MIN_SIDEBAR_WIDTH - HANDLE_POINT}
          maxSize={MAX_SIDEBAR_WIDTH - HANDLE_POINT}
          fixed
          visible={sidebarDocked()}
          testID="sidebar"
        >
          {/* One sidebar outlet: here from 600 pt up, in the drawer below. */}
          <If when={!isCompact()}>
            <SidebarFrame />
          </If>
        </ResizablePanel>
        <ResizablePanel
          minSize={
            isCompact() ? 0 : sidePanelColumnVisible() ? SIDE_PANEL_COLUMN_MIN_WINDOW_WIDTH : MIN_DESKTOP_CENTER_WIDTH
          }
          class={panesShown() ? undefined : "bg-surface0"}
          testID="main-area"
        >
          <View class="min-h-0 flex-1 flex-row">
          <WindowLayoutDivisionGap sidebarVisible={sidebarDocked()} />
          <ResizablePanelGroup
            class={panesShown() ? "flex-1" : "flex-1 bg-border"}
            handleClass={SIDE_PANEL_HANDLE_CLASS}
            handleAccessibilityLabel="Resize side panel"
            onResize={(e) => {
              if (sidePanelColumnVisible() && e.sizes.length === 2) setSidePanelWidth(e.sizes[1]! + HANDLE_POINT);
            }}
          >
            <ResizablePanel minSize={isCompact() ? 0 : SIDE_PANEL_CHAT_MIN_WIDTH} testID="main-column">
              <View class={cx("min-h-0 flex-1", paneClass())} testID="main-pane">
                <MobilePanels drawer={() => <SidebarFrame drawer />}>
                  {/* The chat's focus area. */}
                  <PaneFocusArea scope={activeSidePanelScope()} pane="chat" class="min-h-0 flex-1 bg-surface0" testID="workspace-chat">
                    <MainSlot />
                  </PaneFocusArea>
                </MobilePanels>
              </View>
            </ResizablePanel>
            <ResizablePanel
              size={shownSidePanelWidth(folderWidth()) - HANDLE_POINT}
              minSize={SIDE_PANEL_MIN_WIDTH - HANDLE_POINT}
              fixed
              visible={sidePanelColumnVisible()}
              testID="side-panel-column"
            >
              <SidePanelColumn />
            </ResizablePanel>
          </ResizablePanelGroup>
          </View>
        </ResizablePanel>
      </ResizablePanelGroup>
      </View>
      <WindowSidebarMenuToggle />
      <SidePanelSheet />
      <OverlayLayer />
      {/* App-shell toast placement: below the header (placement "app-shell"):
          insets.top + the compact header's top padding + the header row. On the compact layout the toast sits at
          the bottom instead, above the sidebar footer in the open drawer or the screen's composer lane. */}
      <ToastHost
        topOffset={safeInsets().top + (isCompact() ? compactHeaderTopPadding() + (isNative && isCompact() ? COMPACT_PHONE_HEADER_HEIGHT : HEADER_INNER_HEIGHT_MOBILE) : (panesShown() ? PANE_GAP : 0) + HEADER_INNER_HEIGHT)}
        bottomOffset={isCompact() ? safeInsets().bottom + (mobilePanel().target === "agent-list" ? sidebarFooterHeight() : composerLaneHeight()) : undefined}
      />
      {/* A dialog takes the focus as it opens: while it is inside, Escape is the dialog's. */}
      <OverlayFocusScope>{props.children}</OverlayFocusScope>
      {/* iOS and Android: the launch screen's look until the first screen is drawn (native-splash). */}
      <LaunchCover />
    </View>
  );
}