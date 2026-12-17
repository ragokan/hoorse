// The sidebar's footer: the footer rows (Usage) and one line of icon buttons under a hairline: Add project, Usage, Hosts,
// then Settings. The Usage line is the usage feature's (src/features/usage).
import { cleanup, View, type ViewRef } from "nsh";
import { reportSidebarFooterHeight, toggleSettings } from "../../../app";
import { densityIconSize, Icon, PRESSABLE_FOCUS_RING, TooltipContent, type IconName, cx, sizingClass } from "../../../ui";
import { addProject, openHosts, openUsage } from "../actions";
import { UsageSidebarItem } from "../../usage";
import { keysOf } from "./SessionRow";

/** The icon line: 44 pt (56 on touch) under a hairline. */
const BOTTOM_LINE_CLASS = cx("flex-row items-center gap-0.5 border-t border-border px-2.5", sizingClass("h", { touch: 56, pointer: 44 }));

export function SidebarFooter() {
  let hostsButton: ViewRef | undefined;
  cleanup(() => reportSidebarFooterHeight(0));
  return (
    <View testID="sidebar-footer" onLayout={(e) => reportSidebarFooterHeight(e.bounds.size.height)}>
      <SidebarFooterRows />
      <View class={BOTTOM_LINE_CLASS} testID="sidebar-footer-bottom-line">
        <FooterIconButton
          label="Add project"
          icon="folder-plus"
          keys={keysOf("agent.new")}
          testID="sidebar-add-project"
          onPress={addProject}
        />
        <FooterIconButton label="Usage" icon="gauge" testID="sidebar-usage-icon" onPress={openUsage} />
        {/* The host picker against the button (the shell's `hosts.open`). */}
        <FooterIconButton
          label="Hosts"
          icon="server"
          testID="sidebar-hosts-trigger"
          ref={(node) => (hostsButton = node)}
          onPress={() => openHosts(hostsButton)}
        />
        <View class="flex-1" />
        <FooterIconButton
          label="Settings"
          align="end"
          icon="settings"
          keys={keysOf("settings.toggle")}
          testID="sidebar-settings"
          onPress={() => toggleSettings()}
        />
      </View>
    </View>
  );
}

/** The footer rows above the icon line: Usage, which shows nothing for a host without usage. */
function SidebarFooterRows() {
  return (
    <View testID="sidebar-footer-rows">
      <UsageSidebarItem />
    </View>
  );
}

function FooterIconButton(props: {
  label: string;
  /** Where the tooltip lines up with the button (default center): the Settings gear at the sidebar's right edge ends at the button. */
  align?: "start" | "center" | "end";
  icon: IconName;
  keys?: string[];
  testID: string;
  ref?: (node: ViewRef) => void;
  onPress: () => void;
}) {
  return (
    <View
      ref={props.ref}
      role="button"
      focusable
      accessibilityLabel={props.label}
      testID={props.testID}
      class={cx(
        "group items-center justify-center hover:bg-surface-sidebar-hover active:bg-interaction-highlight",
        sizingClass("size", { touch: 44, pointer: 28 }),
        "rounded-(--radius-control)",
        PRESSABLE_FOCUS_RING.inside,
      )}
      tooltip={<TooltipContent label={props.label} keys={props.keys} placement="top" align={props.align} offset={8} delay={300} />}
      onPress={() => props.onPress()}
    >
      <Icon name={props.icon} size={densityIconSize("md")} color="foreground-muted" hoverColor="foreground" />
    </View>
  );
}