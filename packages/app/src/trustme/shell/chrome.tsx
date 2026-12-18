// The sidebar's fixed rows: the brand, Dashboard and New agent, and the footer with the person and Settings.
import { Image, signal, View } from "nsh";
import { isCompact, navigate, route, showMobileAgent, sidebarOwnsTopLeft, SidebarCloseButton, toggleSettings } from "../../app";
import trustmeMark from "../../../assets/images/trustme/icon.png";
import { Icon, IconButton, PRESSABLE_FOCUS_RING, Pressable, RADIUS, sizingClass, sizingRadius, touchFloorSlop, UiText, cx, densityIconSize, type IconName } from "../../ui";
import { PersonAvatar } from "../people/avatar";
import type { PersonView } from "../people/types";
import { openNewAgent } from "./new-agent";
import { ROW_INSET_CLASS } from "./rows";

const NAV_ROW_CLASS = cx(
  "flex-row items-center active:bg-surface2",
  sizingClass("min-h", { touch: 44, pointer: 32 }),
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
          <Icon name={props.icon} size={densityIconSize("md")} color={strong() ? "foreground" : "foreground-muted"} />
          <UiText size="base" weight="book" color={strong() ? "foreground" : "foreground-secondary"} numberOfLines={1} class="min-w-0 flex-1">
            {props.label}
          </UiText>
          <If when={(props.badge?.() ?? 0) > 0}>
            <View class="h-5 min-w-5 items-center justify-center rounded-(--radius-control) bg-accent px-1.5" testID={props.testID + "-badge"}>
              <UiText control size="xs" weight="semibold" color="accent-foreground">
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
    <View class={cx("flex-row items-center", ROW_INSET_CLASS, sizingClass("pb", { touch: 6, pointer: 4 }))} testID="trustme-sidebar-brand">
      <View class={cx("min-w-0 flex-1 flex-row items-center gap-2.5", sizingClass("px", { touch: 12, pointer: 10 }))}>
        <Image src={trustmeMark} style={{ width: 28, height: 28, borderRadius: RADIUS.control }} accessibilityLabel="Trustme" />
        <UiText size="lg" weight="semibold" numberOfLines={1} class="min-w-0 flex-1">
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

export function TrustmeTopNav(props: { needsYou: () => number }) {
  const leave = () => {
    if (isCompact()) showMobileAgent();
  };
  return (
    <View
      class={cx("gap-0 border-b border-border pb-1 md:gap-px md:pb-2.5", sidebarOwnsTopLeft() ? "pt-1" : sizingClass("pt", { touch: 2, pointer: 8 }))}
      testID="trustme-sidebar-nav"
    >
      <TrustmeBrand />
      <NavRow
        label="Dashboard"
        icon="house"
        active={() => route().kind === "dashboard"}
        badge={props.needsYou}
        testID="trustme-sidebar-dashboard"
        onPress={() => {
          leave();
          navigate({ kind: "dashboard" });
        }}
      />
      <NavRow
        label="New agent"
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

export function TrustmeFooter(props: { me: () => PersonView | undefined }) {
  const settingsActive = () => route().kind === "settings";
  const openSettings = () => {
    if (isCompact()) showMobileAgent();
    toggleSettings();
  };
  return (
    <View class={cx("flex-row items-center border-t border-border", ROW_INSET_CLASS, sizingClass("py", { touch: 8, pointer: 6 }))} testID="trustme-sidebar-footer">
      <Pressable
        role="button"
        accessibilityLabel={props.me()?.name ?? "Profile"}
        testID="trustme-sidebar-person"
        class={cx("min-w-0 flex-1 flex-row items-center gap-2.5 rounded-(--radius-control) px-2 active:bg-surface2", sizingClass("min-h", { touch: 44, pointer: 34 }), PRESSABLE_FOCUS_RING.inside)}
        onPress={openSettings}
      >
        <PersonAvatar name={props.me()?.name ?? "?"} avatar={props.me()?.avatar} size={isCompact() ? 32 : 26} />
        <UiText size="base" weight="medium" color="foreground-secondary" numberOfLines={1} class="min-w-0 flex-1" testID="trustme-sidebar-person-name">
          {props.me()?.name ?? ""}
        </UiText>
      </Pressable>
      <IconButton
        icon="settings"
        accessibilityLabel="Settings"
        tooltip="Settings"
        active={settingsActive()}
        testID="trustme-sidebar-settings"
        onPress={openSettings}
      />
    </View>
  );
}
