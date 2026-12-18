// The left sidebar's content below the shell's chrome row: the nav rows, the session list
// (or its skeleton and empty states), each host's callout, the shell's active callout, and the footer.
import { cleanup, computed, effect, untracked, View, windowSize } from "nsh";
import {
  activeSidebarCallout,
  dismissSidebarCallout,
  isCompact,
  isNative,
  mobilePanel,
  showMobileAgent,
  SidebarCloseButton,
} from "../../../app";
import { useCore, type HostStore } from "../../../core";
import { cx, sizingClass } from "../../../ui";
import { BoardSidebarSection } from "../../board/sidebar/section";
import { HostOfflineNote } from "../../hosts/offline-note";
import { resolveSidebarNavLayout } from "../logic";
import { SIDEBAR_NAV_IDS } from "../nav-visibility";
import { addHost, addProject, openHostSettings, registerSidebarActions } from "../actions";
import { createSidebarState, SidebarContext, useSidebar } from "../state";
import { SidebarFooter } from "./Footer";
import { SidebarNavRows } from "./NavRows";
import {
  SidebarCallout,
  SidebarListSkeleton,
  SidebarProjectEmptyState,
  type CalloutAction,
} from "./Placeholders";
import { SessionsSectionHeader } from "./SectionHeader";
import { SessionList } from "./SessionList";
import { SessionRenameSheet } from "./RenameSheet";
import { pullSidebarChats } from "../warm";
import { DaemonOutdatedCalloutSource } from "../daemon-outdated-callout-source";

/** The Board's section above the sessions; none where the build has no Board (Trustme). */
const BOARD_SECTION = SIDEBAR_NAV_IDS.includes("board");

/** The sidebar slot's component: give it to `SidebarSlot.register`. */
export function Sidebar() {
  const core = useCore();
  const state = createSidebarState(core);
  cleanup(registerSidebarActions(state));
  // Opening the compact drawer pulls each host's newest changed chats
  // and reads the stored pages of its newest into memory, so the chat a tap opens has its messages on screen.
  // Off the phones the hosts have no preload, so it reads nothing.
  const drawerOpen = computed(() => isCompact() && mobilePanel().target === "agent-list");
  effect(() => {
    if (drawerOpen()) untracked(() => pullSidebarChats(core));
  });
  // The window's height decides rows or strip (useWindowDimensions in DesktopSidebar).
  const navLayout = () => resolveSidebarNavLayout(windowSize().height);
  return (
    <SidebarContext.Provider value={state}>
      <View class="min-h-0 flex-1" testID="session-sidebar">
        {/* The compact drawer: the round X ends the first row and a row
            closes the drawer before it navigates. The shell pads the drawer's safe areas. */}
        <If when={isCompact()} else={<SidebarNavRows layout={navLayout()} />}>
          <SidebarNavRows
            layout={navLayout()}
            onBeforeNavigate={showMobileAgent}
            firstRowTrailing={() => <SidebarCloseButton onPress={showMobileAgent} />}
          />
        </If>
        <SidebarList />
        {/* DaemonOutdatedCalloutSource (_layout.tsx in the source): shows the outdated-daemon
            callout through the registry below while the active host's daemon is older than the app. */}
        <DaemonOutdatedCalloutSource core={core} />
        <SidebarCalloutSlot />
        <SidebarFooter />
        <SessionRenameSheet />
      </View>
    </SidebarContext.Provider>
  );
}

/**
 * The shell's active callout: iOS, Android and every compact sidebar show only
 * the callouts marked `native`.
 */
function SidebarCalloutSlot() {
  return (
    <If when={activeSidebarCallout({ nativeOnly: isNative || isCompact() })}>
      {(callout) => (
        <SidebarCallout
          title={callout().title}
          description={callout().description}
          actions={callout().actions}
          onDismiss={callout().dismissible === false ? undefined : () => dismissSidebarCallout(callout().id)}
          testID={callout().testID}
        />
      )}
    </If>
  );
}

function SidebarList() {
  const state = useSidebar();
  const prefs = state.core.sidebar;
  const model = state.model;
  const hosts = () => state.core.hosts();
  const loading = () =>
    hosts().length > 0 &&
    model.allProjects().length === 0 &&
    (!prefs.ready() ||
      (model.tree().length === 0 &&
        hosts().every((host) => {
          const availability = host.availability();
          return availability === "loading" || availability === "connecting";
        })));
  const showHeader = () => model.projects().length > 0 || model.tree().length > 0;
  return (
    <View class="min-h-0 flex-1" testID="sidebar-session-list">
      <If when={!loading()} else={<SidebarListSkeleton />}>
        {/* The list hides its scroll indicator (showsVerticalScrollIndicator={false}). */}
        <View class="min-h-0 flex-1" testID="sidebar-status-list">
          <Each of={hosts()} key={(host) => host.id}>
            {(host) => (
              <HostOfflineNote host={host()} named={hosts().length > 1} class={cx("shrink-0 pb-0.5 pt-2", sizingClass("px", { touch: 22, pointer: 18 }))} testID="sidebar-offline-note" />
            )}
          </Each>
          <SessionList
            header={
              <>
                <If when={BOARD_SECTION}>
                  <BoardSidebarSection onBeforeNavigate={isCompact() ? showMobileAgent : undefined} />
                </If>
                <If when={showHeader()}>
                  <SessionsSectionHeader />
                </If>
              </>
            }
            footer={
              <View>
                <If when={model.allProjects().length === 0}>
                  <SidebarProjectEmptyState onAddProject={() => (hosts().length ? addProject() : addHost())} />
                </If>
              </View>
            }
          />
        </View>
        <Each of={hosts()} key={(host) => host.id}>
          {(host) => <HostCallout host={host()} />}
        </Each>
      </If>
    </View>
  );
}

/**
 * A reachable host whose sessions cannot be shown (per the Core's `availability()`: unavailable,
 * unsupported version, refused subscription, failed read): what went wrong, Retry where it can
 * help (re-subscribe or re-read) and Host settings.
 */
function HostCallout(props: { host: HostStore }) {
  const actions = (): CalloutAction[] => [
    ...(props.host.availabilityRetry()
      ? [{ label: "Retry", onPress: () => void props.host.retryAvailability().catch(() => {}) }]
      : []),
    { label: "Host settings", onPress: () => openHostSettings(props.host.id) },
  ];
  return (
    <If when={props.host.availabilityMessage()}>
      {(description) => (
        <SidebarCallout
          title={props.host.name()}
          titleWeight="book"
          description={description()}
          actions={actions()}
          testID="sidebar-host-callout"
        />
      )}
    </If>
  );
}