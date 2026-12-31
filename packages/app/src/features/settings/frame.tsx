// The settings screen. Wide (≥ 600 pt): the split view, a 320 pt `surface-sidebar` column with Back, "This device" pages
// and the "Host" group (host picker and host pages), and the detail pane (min 400) holding the page in a
// PageLayout under its title; `/settings` shows the default page (Saved hosts). Compact (< 600 pt, phones and iPad Split View): a stack,
// `/settings` (page "") is the sidebar as a list of islands under a "Settings" back header, and each page is a
// page of its own with the title in its back header; choosing pushes, Back dismisses to the list.
import { type JSX, Scroll, signal, untracked, View } from "nsh";
import { CoreContext, type HostStore } from "../../core";
import {
  BackHeader,
  closeSettings,
  dismiss,
  dismissAll,
  dismissTo,
  HEADER_INNER_HEIGHT,
  isCompact,
  isDesktop,
  navigate,
  PageLayout,
  panesShown,
  route,
  safeInset,
  settingsPage,
  settingsPages,
  SETTINGS_ROOT_PAGE,
  stack,
  topLeftObstruction,
  type Route,
  type ScreenProps,
  type SettingsPage,
} from "../../app";
import { BookTextProvider, ComboboxPopover, cx, densityIconSize, Icon, IconButton, type IconName, TOOLTIP_DELAY, UiText } from "../../ui";
import { AddHostDialogs, openAddHost } from "../hosts/add-host";
import { HostStatusDot } from "../hosts/HostStatusDot";
import { hostLabel, sortedHosts } from "../hosts/model";
import { ADD_HOST_OPTION, addHostPickerOption, hostPickerOption, retryOfflineHosts } from "../hosts/host-picker";
import { HostNotFound } from "../hosts/pages";
import { devicePagesInOrder, hostGroupListed, pageListed, settingsRouteView } from "./navigation";
// The palette's state module, not its index: the index reaches add-project and hosts, which import this file.
import { openCommandCenter } from "../palette/state";

export const SETTINGS_DESKTOP_SIDEBAR_WIDTH = 320;
export const SETTINGS_DESKTOP_DETAIL_MIN_WIDTH = 400;

/** The page a device host page lives under (`settings { page: "hosts", hostId }`). */
export const DEVICE_HOSTS_PAGE = "hosts";

/**
 * isSettingsNavigationAvailable: Shortcuts needs a hardware keyboard and Notifications the desktop app. iOS and
 * Android detect no hardware keyboard, so both are desktop pages.
 */
export function settingsPageAvailable(page: SettingsPage): boolean {
  if (!pageListed(page)) return false;
  if (page.hardwareKeyboardOnly && !isDesktop) return false;
  return !page.desktopOnly || isDesktop;
}

function availablePages(scope: "device" | "host"): SettingsPage[] {
  return (scope === "device" ? devicePagesInOrder() : settingsPages(scope)).filter(settingsPageAvailable);
}

/** Pushes onto the stack on compact layouts, replaces the single detail route on wide ones. */
function openSettingsRoute(target: Route): void {
  navigate(target, isCompact() ? {} : { replace: true });
}

type SettingsTarget = { page: string; hostId?: string };

/** Dismisses back to the target on the compact Settings stack (the shell's `dismissTo`). */
export function dismissToSettings(target: SettingsTarget): void {
  dismissTo({ kind: "settings", ...target });
}


/** The host the Host group scopes to when the route names none (selectSettingsHost). */
const selectedSettingsHost = signal<string | null>(null);

export function selectSettingsHost(hostId: string | null): void {
  selectedSettingsHost.set(hostId);
}

export interface SettingsView {
  page: string;
  hostId?: string;
}

/** A device host page: Saved hosts › a host. */
export function isDeviceHostView(view: SettingsView): boolean {
  return view.page === DEVICE_HOSTS_PAGE && !!view.hostId;
}

/** A page of the Host group. */
export function isHostView(view: SettingsView): boolean {
  return !!view.hostId && !isDeviceHostView(view);
}

/** The host the Host group scopes to: the route's, else the picker's, else the local host, else the first. */
export function resolveActiveHost(view: SettingsView, hosts: readonly HostStore[]): HostStore | null {
  if (view.hostId) return hosts.find((h) => h.id === view.hostId) ?? null;
  const chosen = selectedSettingsHost();
  return (
    (chosen ? hosts.find((h) => h.id === chosen) : undefined) ??
    hosts.find((h) => h.entry().kind === "local") ??
    hosts[0] ??
    null
  );
}

/** Opens the add host flow; a saved host opens on its device page. */
export function addHostFromSettings(): void {
  openAddHost({
    onAdded: (hostId) => {
      selectSettingsHost(hostId);
      openSettingsRoute({ kind: "settings", page: DEVICE_HOSTS_PAGE, hostId });
    },
  });
}

/** This device's page for a host (Saved hosts › host). */
export function openDeviceHost(hostId: string): void {
  selectSettingsHost(hostId);
  openSettingsRoute({ kind: "settings", page: DEVICE_HOSTS_PAGE, hostId });
}

/** How the compact Settings stack leaves a removed host. */
export type HostRemovalReturn =
  /** Pop the removed host's entries, then open Saved hosts unless it is already below them. */
  | { kind: "pop"; count: number; pushSavedHosts: boolean }
  /** The removed host's entries start the stack: pop to its first and replace it. */
  | { kind: "replaceStack" };

const namesHost = (entry: Route | undefined, hostId: string) => entry?.kind === "settings" && entry.hostId === hostId;
const isSavedHosts = (entry: Route | undefined) => entry?.kind === "settings" && entry.page === DEVICE_HOSTS_PAGE && !entry.hostId;

/**
 * planReturnAfterHostRemoval: every entry from the removed host's first one up is dropped, so neither the
 * header nor Android's Back can return to a host that is gone; Saved hosts lands above what was below them,
 * usually the Settings list. When the user went Back while the removal ran (`stillOnPage` false), their page
 * stays: only the host's entries still on top go, and nothing opens over what is left.
 */
export function planReturnAfterHostRemoval(entries: readonly Route[], hostId: string, stillOnPage = true): HostRemovalReturn {
  let first = entries.findIndex((entry) => namesHost(entry, hostId));
  if (!stillOnPage) {
    first = entries.length;
    while (first > 0 && namesHost(entries[first - 1], hostId)) first -= 1;
  }
  if (first === 0) return { kind: "replaceStack" };
  const keep = first === -1 ? entries.length : first;
  return { kind: "pop", count: entries.length - keep, pushSavedHosts: stillOnPage && !isSavedHosts(entries[keep - 1]) };
}

/**
 * Leaving a removed host: compact follows `planReturnAfterHostRemoval` over the Settings stack; wide replaces its
 * one page with Saved hosts while it names the host.
 */
export function returnAfterHostRemoval(hostId: string): void {
  const current = route();
  if (current.kind !== "settings") return;
  const stillOnPage = current.hostId === hostId;
  const savedHosts: Route = { kind: "settings", page: DEVICE_HOSTS_PAGE };
  if (!isCompact()) {
    if (stillOnPage) navigate(savedHosts, { replace: true });
    return;
  }
  const plan = planReturnAfterHostRemoval(stack(), hostId, stillOnPage);
  if (plan.kind === "replaceStack") {
    dismissAll();
    navigate(savedHosts, { replace: true });
    return;
  }
  dismiss(plan.count);
  if (plan.pushSavedHosts) navigate(savedHosts);
}

/**
 * returnFromSettings: a compact page's Back. A host's device page goes to Saved hosts, any other page to the
 * list; the list itself leaves Settings.
 */
export function returnFromSettings(view: SettingsView): void {
  if (!view.page) return closeSettings();
  if (isDeviceHostView(view)) return dismissToSettings({ page: DEVICE_HOSTS_PAGE });
  dismissToSettings({ page: SETTINGS_ROOT_PAGE });
}

// ---- sidebar ---------------------------------------------------------------------------------

// sidebarStyles.item: `{ xs, md }` values as `max-md:` (compact draws each group as an island of 52 pt `surface1`
// tiles; wide keeps a plain list). From `md` up the height is `density.tightRowHeight`: 44 pt where touch is the
// primary input (an iPad), 28 elsewhere. The pressed fill gets one more variant so it beats the compact tile's fill.
const ITEM_CLASS =
  "flex-row items-center gap-2 min-h-7 py-1 px-2 rounded-(--radius-control) hover:bg-surface-sidebar-hover active:bg-surface2 " +
  "pointer-coarse:md:min-h-11 " +
  "max-md:gap-3 max-md:min-h-[52px] max-md:px-4 max-md:rounded-none max-md:bg-surface1 max-md:active:bg-surface2";
/** densityIconSize("md"): 20 pt touch-sized (compact, or iOS and Android), 16 pointer-sized. */
const itemIconSize = () => densityIconSize("md");
/** sidebarStyles.label / pickerTriggerLabel: `lg` on compact, `base` on wide. */
const itemTextSize = () => (isCompact() ? "lg" : "base");

function SidebarItem(props: {
  label: string;
  icon: IconName;
  selected: boolean;
  testID: string;
  onPress: () => void;
}) {
  return (
    <View
      role="button"
      focusable
      accessibilityLabel={props.label}
      accessibilityState={{ selected: props.selected }}
      testID={props.testID}
      class={cx(ITEM_CLASS, props.selected && "bg-surface-sidebar-hover")}
      onPress={() => props.onPress()}
    >
      <Icon name={props.icon} size={itemIconSize()} color={props.selected ? "foreground" : "foreground-muted"} />
      <UiText size={itemTextSize()} color={props.selected ? "foreground" : "foreground-muted"} class="flex-1" numberOfLines={1}>
        {props.label}
      </UiText>
    </View>
  );
}

/** A labelled group of sidebar rows. On compact layouts the rows sit together in one island. */
function SidebarGroup(props: { label?: string; children?: JSX.Element }) {
  return (
    <View class="gap-0.5 px-2 py-2 max-md:gap-1">
      <If when={props.label}>
        <UiText size="base" color="foreground-muted" class="px-2 py-1 max-md:px-4">
          {props.label ?? ""}
        </UiText>
      </If>
      <View class="gap-0.5 overflow-hidden max-md:gap-[2px] max-md:rounded-(--radius-container)">{props.children}</View>
    </View>
  );
}

/** The "header" variant: 36 tall, 8 in, a bottom border. */
export function SidebarHeaderRow(props: { icon: IconName; label: string; testID?: string; onPress: () => void }) {
  return (
    <View class="justify-center border-b border-border px-2 select-none" style={{ height: HEADER_INNER_HEIGHT }}>
      <View
        role="button"
        focusable
        accessibilityLabel={props.label}
        testID={props.testID}
        class="group min-h-7 flex-row items-center gap-2 rounded-(--radius-control) px-2 py-1 hover:bg-surface-sidebar-hover active:bg-surface2"
        onPress={() => props.onPress()}
      >
        <Icon name={props.icon} size="md" color="foreground-muted" hoverColor="foreground" />
        <UiText size="base" color="foreground-muted" class="shrink group-hover:text-foreground">
          {props.label}
        </UiText>
      </View>
    </View>
  );
}

/**
 * The Host group's picker (`HostPicker` over the shared host picker): a quiet row
 * opening the hosts (status dot, label, the connection in use; the active one checked), then Add host;
 * below it, start-aligned, min width 240, no search. Opening retries offline hosts.
 */
function HostPicker(props: { hosts: readonly HostStore[]; active: HostStore | null; onSelect: (id: string) => void }) {
  const open = signal(false);
  return (
    <ComboboxPopover
      open={open()}
      onOpenChange={(next) => {
        if (next) retryOfflineHosts(untracked(() => props.hosts));
        open.set(next);
      }}
      options={[
        ...props.hosts.map((host) => hostPickerOption(host, { testID: `settings-host-picker-item-${host.id}` })),
        addHostPickerOption("settings-add-host"),
      ]}
      value={props.active?.id ?? ""}
      onSelect={(value) => (value === ADD_HOST_OPTION ? addHostFromSettings() : props.onSelect(value))}
      searchable={false}
      touchRows={isCompact()}
      // SharedHostPicker `title`: the compact layout's sheet shows it.
      title="Switch host"
      minWidth={240}
      testID="settings-host-picker-menu"
      trigger={
        <View
          role="button"
          focusable
          accessibilityLabel="Switch host"
          testID="settings-host-picker"
          class={cx(ITEM_CLASS, open() && "bg-surface-sidebar-hover")}
        >
          <If when={props.active}>
            <View class="size-4 items-center justify-center">
              <HostStatusDot host={props.active!} />
            </View>
          </If>
          <UiText size={itemTextSize()} class="min-w-0 flex-1" numberOfLines={1}>
            {props.active ? hostLabel(props.active) : "Host"}
          </UiText>
          <Icon name="chevron-down" size={14} color="foreground-muted" testID="settings-host-picker-chevron" />
        </View>
      }
    />
  );
}

function SettingsSidebar(props: { view: SettingsView; hosts: readonly HostStore[]; layout: "desktop" | "mobile" }) {
  const active = () => resolveActiveHost(props.view, props.hosts);
  const selectedDevicePage = () => (isHostView(props.view) ? null : props.view.page);
  const selectedHostPage = () => (isHostView(props.view) ? props.view.page : null);
  const selectHost = (hostId: string) => {
    selectSettingsHost(hostId);
    if (props.view.hostId) openSettingsRoute({ kind: "settings", page: props.view.page, hostId });
  };
  const selectHostPage = (page: string) => {
    const host = active();
    if (!host) return addHostFromSettings();
    openSettingsRoute({ kind: "settings", page, hostId: host.id });
  };
  const body = () => (
    <>
      <SidebarGroup label="This device">
        <Each of={availablePages("device")} key={(page) => page.id}>
          {(page) => (
            <SidebarItem
              label={page().label}
              icon={page().icon}
              selected={selectedDevicePage() === page().id}
              testID={`settings-section-${page().id}`}
              onPress={() => openSettingsRoute({ kind: "settings", page: page().id })}
            />
          )}
        </Each>
      </SidebarGroup>
      <If when={hostGroupListed()}>
        <If
          when={props.hosts.length > 0}
          else={
            <SidebarGroup>
              <SidebarItem label="Add host" icon="plus" selected={false} testID="settings-add-host" onPress={() => addHostFromSettings()} />
            </SidebarGroup>
          }
        >
          <SidebarGroup label="Host">
            <HostPicker hosts={props.hosts} active={active()} onSelect={selectHost} />
            <Each of={availablePages("host")} key={(page) => page.id}>
              {(page) => (
                <SidebarItem
                  label={page().label}
                  icon={page().icon}
                  selected={selectedHostPage() === page().id}
                  testID={`settings-host-section-${page().id}`}
                  onPress={() => selectHostPage(page().id)}
                />
              )}
            </Each>
          </SidebarGroup>
        </If>
      </If>
    </>
  );
  return (
    <If
      when={props.layout === "desktop"}
      else={
        // sidebarStyles.mobileContainer: the list fills the compact root's scroll, 8 pt in.
        <View accessibilityLabel="Settings" role="navigation" testID="settings-sidebar" class="px-2 py-2">
          {body()}
        </View>
      }
    >
      <View
        accessibilityLabel="Settings"
        role="navigation"
        testID="settings-sidebar"
        class={cx("shrink bg-surface-sidebar", panesShown() ? "mr-1 overflow-hidden rounded-(--radius-pane)" : "border-r border-border")}
        style={{ width: SETTINGS_DESKTOP_SIDEBAR_WIDTH }}
      >
        {/* innerContainerStyle: the top safe area on an iPad; on the Mac, below the traffic lights. */}
        <View desktop={{ windowDrag: true }} style={{ paddingTop: safeInset("top", topLeftObstruction()?.height ?? 0) }}>
          <SidebarHeaderRow icon="arrow-left" label="Back" testID="settings-back-to-workspace" onPress={() => closeSettings()} />
        </View>
        <Scroll class="flex-1" testID="settings-sidebar-scroll-body">
          {body()}
        </Scroll>
      </View>
    </If>
  );
}

// ---- detail ----------------------------------------------------------------------------------

function detailPage(view: SettingsView): SettingsPage | undefined {
  return isDeviceHostView(view) ? settingsPage(DEVICE_HOSTS_PAGE) : settingsPage(view.page, view.hostId);
}

function SettingsDetail(props: { view: SettingsView; hosts: readonly HostStore[] }) {
  const hostMissing = () => !!props.view.hostId && !props.hosts.some((h) => h.id === props.view.hostId);
  const content = () => {
    if (hostMissing()) return <HostNotFound />;
    const page = detailPage(props.view);
    // A page this platform doesn't list (Notifications, Shortcuts on iOS and Android) renders nothing.
    if (page && !settingsPageAvailable(page)) return null;
    if (!page?.render) return <View testID={`settings-page-placeholder-${props.view.page}`} />;
    const render = page.render;
    return render({ hostId: props.view.hostId });
  };
  return <View testID={`settings-page-${props.view.page}`}>{content()}</View>;
}

function detailTitle(view: SettingsView, hosts: readonly HostStore[]): string | undefined {
  if (isDeviceHostView(view)) {
    const host = hosts.find((h) => h.id === view.hostId);
    return host ? hostLabel(host) : "Saved hosts";
  }
  return settingsPage(view.page, view.hostId)?.label;
}

export function SettingsSearchTrigger() {
  return (
    <IconButton
      icon="search"
      size="small"
      glyphSize={16}
      accessibilityLabel="Search"
      hoverColor="foreground-muted"
      tooltip={isDesktop ? "Search" : undefined}
      tooltipDelay={TOOLTIP_DELAY.toolbar}
      testID="settings-search"
      // `openCommandCenter()` reports to the shell's open flag itself.
      onPress={() => openCommandCenter()}
    />
  );
}

/** The settings route's screen. */
export function SettingsScreen(props: ScreenProps<"settings">) {
  const core = CoreContext();
  // Wide Settings has no root page: `/settings` shows the default page (Saved hosts); compact, the list (SETTINGS_ROOT_PAGE).
  const view = (): SettingsView => settingsRouteView(props.route.page, props.route.hostId);
  // Compact's `""` is the list itself; a page goes through the same mapping as wide's.
  const compactView = (): SettingsView =>
    props.route.page ? settingsRouteView(props.route.page, props.route.hostId) : { page: "", hostId: props.route.hostId };
  const hosts = () => sortedHosts(core);
  const wide = () => (
    // Its page list and its page are two panes in place of the main column's one, the window's gap (PANE_GAP) apart.
    <View class={cx("flex-1 flex-row", panesShown() && "bg-surface-shell")}>
      <SettingsSidebar view={view()} hosts={hosts()} layout="desktop" />
      <View class={cx("flex-1", panesShown() && "overflow-hidden rounded-(--radius-pane) bg-surface0")} style={{ minWidth: SETTINGS_DESKTOP_DETAIL_MIN_WIDTH }} testID="settings-detail-pane">
        {/* The detail holds only the top-right corner: the settings sidebar holds the traffic lights. */}
        <PageLayout
          corners="top-right"
          title={detailTitle(view(), hosts())}
          actions={<SettingsSearchTrigger />}
          titleTestID="settings-detail-header-title"
          testID="settings-detail-scroll-body"
        >
          <SettingsDetail view={view()} hosts={hosts()} />
        </PageLayout>
      </View>
    </View>
  );
  // Compact: the root is the sidebar as a full-screen list; a page is a page of its own.
  const compact = () => (
    <If
      when={compactView().page}
      else={
        <View class="flex-1 bg-surface0">
          <BackHeader title="Settings" onBack={() => closeSettings()} rightContent={<SettingsSearchTrigger />} />
          <Scroll class="flex-1" testID="settings-compact-body">
            <View style={{ paddingBottom: safeInset("bottom") }}>
              <SettingsSidebar view={compactView()} hosts={hosts()} layout="mobile" />
            </View>
          </Scroll>
        </View>
      }
    >
      {/* PageLayout's compact branch: the title and the search in a back header. */}
      <PageLayout
        title={detailTitle(compactView(), hosts())}
        onBack={() => returnFromSettings(compactView())}
        actions={<SettingsSearchTrigger />}
        testID="settings-compact-body"
      >
        <SettingsDetail view={compactView()} hosts={hosts()} />
      </PageLayout>
    </If>
  );
  return (
    <BookTextProvider>
    <View class="flex-1 bg-surface0" testID="settings-screen">
      <If when={isCompact()} else={wide()}>
        {compact()}
      </If>
      <AddHostDialogs />
    </View>
    </BookTextProvider>
  );
}
