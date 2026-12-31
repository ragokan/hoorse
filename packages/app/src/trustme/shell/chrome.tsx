// The sidebar's fixed rows: the brand, Dashboard, Schedules and New helper, and the person at the foot, who opens Settings.
import { Image, signal, View } from "nsh";
import { isCompact, route, showMobileAgent, sidebarOwnsTopLeft, SidebarCloseButton, toggleSettings } from "../../app";
import trustmeMark from "../../../assets/images/trustme/icon.png";
import { Icon, PRESSABLE_FOCUS_RING, Pressable, RADIUS, sizingClass, sizingRadius, touchFloorSlop, UiText, cx, type IconName } from "../../ui";
import { PersonAvatar } from "../people/avatar";
import type { PeopleListPayload } from "../people/types";
import { dashboardView, showDashboardView, type DashboardView } from "../dashboard/view";
import { listed } from "../requests/words";
import { firstName } from "./format";
import { openNewAgent } from "./new-agent";
import { ROW_INSET_CLASS } from "./rows";

const NAV_ROW_CLASS = cx(
  "flex-row items-center active:bg-surface2",
  sizingClass("min-h", { touch: 48, pointer: 40 }),
  sizingRadius({ touch: "container", pointer: "control" }),
  PRESSABLE_FOCUS_RING.inside,
);

function NavRow(props: {
  label: string;
  icon: IconName;
  active?: () => boolean;
  badge?: () => number;
  testID: string;
  onPress: () => void;
}) {
  const hovered = signal(false);
  const active = () => props.active?.() ?? false;
  const strong = () => hovered() || active();
  const slop = touchFloorSlop(40);
  return (
    <View class={ROW_INSET_CLASS}>
      <View
        role="button"
        focusable
        accessibilityLabel={props.label}
        accessibilityState={{ selected: active() }}
        testID={props.testID}
        class={cx(NAV_ROW_CLASS, strong() && "bg-surface-sidebar-hover")}
        hitSlop={slop === undefined ? undefined : { top: slop, bottom: slop }}
        onMouseEnter={() => hovered.set(true)}
        onMouseLeave={() => hovered.set(false)}
        onPress={() => props.onPress()}
      >
        <View class={cx("min-w-0 flex-1 flex-row items-center", sizingClass("gap", { touch: 14, pointer: 10 }), sizingClass("px", { touch: 12, pointer: 10 }))}>
          <Icon name={props.icon} size={20} color="foreground" />
          <UiText size={isCompact() ? "lg" : "base"} weight="medium" numberOfLines={1} class="min-w-0 flex-1">
            {props.label}
          </UiText>
          <If when={(props.badge?.() ?? 0) > 0}>
            <View class="h-6 min-w-6 items-center justify-center rounded-(--radius-control) bg-accent px-1.5" testID={props.testID + "-badge"}>
              <UiText control size="compact" weight="semibold" color="accent-foreground">
                {String(Math.min(99, props.badge?.() ?? 0))}
              </UiText>
            </View>
          </If>
        </View>
      </View>
    </View>
  );
}

export function TrustmeBrand() {
  return (
    <View class={cx("flex-row items-center", ROW_INSET_CLASS, sizingClass("pb", { touch: 10, pointer: 10 }))} testID="trustme-sidebar-brand">
      <View class={cx("min-w-0 flex-1 flex-row items-center gap-2.5", sizingClass("px", { touch: 12, pointer: 10 }))}>
        <Image src={trustmeMark} style={{ width: 32, height: 32, borderRadius: RADIUS.control }} accessibilityLabel="Trustme" />
        <UiText size="xl" weight="semibold" numberOfLines={1} class="min-w-0 flex-1">
          Trustme
        </UiText>
      </View>
      <If when={isCompact()}>
        <View class="-my-0.5 shrink-0">
          <SidebarCloseButton onPress={showMobileAgent} />
        </View>
      </If>
    </View>
  );
}

export function TrustmeTopNav(props: { waiting: () => number }) {
  const leave = () => {
    if (isCompact()) showMobileAgent();
  };
  const shows = (view: DashboardView) => route().kind === "dashboard" && dashboardView() === view;
  const show = (view: DashboardView) => {
    leave();
    showDashboardView(view);
  };
  return (
    <View
      class={cx("gap-0 border-b border-border pb-1 md:gap-px md:pb-2.5", sidebarOwnsTopLeft() ? "pt-1" : sizingClass("pt", { touch: 8, pointer: 14 }))}
      testID="trustme-sidebar-nav"
    >
      <TrustmeBrand />
      <NavRow
        label="Dashboard"
        icon="house"
        active={() => shows("home")}
        badge={props.waiting}
        testID="trustme-sidebar-dashboard"
        onPress={() => show("home")}
      />
      <NavRow label="Schedules" icon="calendar-clock" active={() => shows("schedules")} testID="trustme-sidebar-schedules" onPress={() => show("schedules")} />
      <NavRow
        label="New helper"
        icon="plus"
        testID="trustme-sidebar-new-agent"
        onPress={() => {
          leave();
          openNewAgent();
        }}
      />
    </View>
  );
}

export function TrustmeFooter(props: { people: () => PeopleListPayload | undefined }) {
  const me = () => props.people()?.people.find((person) => person.id === props.people()?.me);
  const others = () => (props.people()?.people ?? []).filter((person) => person.id !== props.people()?.me).map((person) => firstName(person.name));
  return (
    <View class={cx("border-t border-border", ROW_INSET_CLASS, sizingClass("py", { touch: 8, pointer: 6 }))} testID="trustme-sidebar-footer">
      <Pressable
        role="button"
        accessibilityLabel={(me()?.name ?? "You") + ", open Settings"}
        accessibilityState={{ selected: route().kind === "settings" }}
        testID="trustme-sidebar-person"
        class={cx("flex-row items-center gap-2.5 rounded-(--radius-control) px-2.5 hover:bg-surface-sidebar-hover active:bg-surface2 selected:bg-surface-sidebar-hover", sizingClass("min-h", { touch: 48, pointer: 42 }), PRESSABLE_FOCUS_RING.inside)}
        onPress={() => {
          if (isCompact()) showMobileAgent();
          toggleSettings();
        }}
      >
        <PersonAvatar name={me()?.name ?? "?"} avatar={me()?.avatar} size={isCompact() ? 32 : 30} />
        <UiText size={isCompact() ? "lg" : "base"} weight="semibold" numberOfLines={1} class="min-w-0 shrink" testID="trustme-sidebar-person-name">
          {me()?.name ?? ""}
        </UiText>
        <UiText size={isCompact() ? "base" : "compact"} color="foreground-muted" numberOfLines={1} class="ml-auto min-w-0 shrink" testID="trustme-sidebar-household">
          {others().length ? "With " + listed(others()) : ""}
        </UiText>
      </Pressable>
    </View>
  );
}
