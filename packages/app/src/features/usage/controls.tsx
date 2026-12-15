// The controls on the right of the Usage title row: the host filter (2+ hosts, compact below 600 pt), Refresh all and the
// Settings cog (340 pt popover on wide, bottom sheet titled "Settings" on compact). Each button uses src/ui's IconButton `compact={isCompact()}` (touch-sized
// 44 pt frame / 20 pt glyph on iOS, Android and compact; 28 pt / 16 pt on Mac) with desktop-only
// 300 ms tooltips (`ToolbarButton enabledOnDesktop enabledOnMobile={false}`).
import { signal, View } from "nsh";
import { isCompact, isDesktop } from "../../app";
import type { HostStore } from "../../core";
import {
  HostFilter,
  IconButton,
  iconButtonGlyphSize,
  Popover,
  SegmentedControl,
  SettingsRow,
  Spinner,
  TOOLTIP_DELAY,
} from "../../ui";
import { hostLabel } from "../hosts";
import { updateUsagePreferences, usagePreferences } from "./state";

export interface UsageHostSelection {
  hosts: readonly HostStore[];
  serverId: string;
  onSelect: (serverId: string) => void;
}

export function UsageControls(props: {
  host: HostStore;
  busy: boolean;
  onRefresh: () => void;
  hostSelection?: UsageHostSelection;
}) {
  const connected = () => props.host.connected();
  return (
    <View class="min-w-0 shrink flex-row items-center gap-2" testID="usage-controls">
      <If when={props.hostSelection && props.hostSelection.hosts.length > 1}>
        <HostFilter
          hosts={props.hostSelection!.hosts}
          label={hostLabel}
          selectedHost={props.hostSelection!.serverId}
          onSelectHost={props.hostSelection!.onSelect}
          includeAllHost={false}
          compact={isCompact()}
          retryOnOpen
          triggerTestID="usage-host-filter-trigger"
          hostOptionTestID={(id) => `usage-host-filter-item-${id}`}
          testID="usage-host-filter"
        />
      </If>
      <If when={connected()}>
        <IconButton
          icon="rotate-cw"
          size="large"
          compact={isCompact()}
          accessibilityLabel="Refresh all"
          tooltip={isDesktop ? "Refresh all" : undefined}
          tooltipDelay={TOOLTIP_DELAY.toolbar}
          disabled={props.busy}
          testID="usage-refresh-all"
          onPress={props.onRefresh}
        >
          {props.busy ? <Spinner size={iconButtonGlyphSize("large", isCompact())} color="foreground-muted" /> : undefined}
        </IconButton>
        <UsageOptions />
      </If>
    </View>
  );
}

const DISPLAY_AS = [
  { value: "used" as const, label: "Used", testID: "usage-display-used" },
  { value: "remaining" as const, label: "Remaining", testID: "usage-display-remaining" },
];

/** The device's Percentages, from the cog (UsageOptions). */
export function UsageOptions() {
  const open = signal(false);
  const fields = () => (
    <View testID="usage-options-surface">
      <SettingsRow label="Percentages">
        <SegmentedControl
          options={DISPLAY_AS}
          value={usagePreferences().displayAs}
          onChange={(displayAs) => updateUsagePreferences((current) => ({ ...current, displayAs }))}
          size="sm"
          testID="usage-display-as"
        />
      </SettingsRow>
    </View>
  );
  const trigger = () => (
    <IconButton
      icon="settings"
      size="large"
      compact={isCompact()}
      accessibilityLabel="Settings"
      tooltip={isDesktop ? "Settings" : undefined}
      tooltipDelay={TOOLTIP_DELAY.toolbar}
      expanded={open()}
      hasPopup
      testID="usage-options-menu"
    />
  );
  // usage/options.tsx:40: `DropdownMenu compactMode="sheet"`, `DropdownMenuContent align="end" width={340} sheetTitle`.
  return (
    <Popover
      open={open()}
      onOpenChange={(next) => open.set(next)}
      align="end"
      class="w-[340px] py-1"
      compactMode="sheet"
      sheetTitle="Settings"
      testID="usage-options"
      trigger={trigger()}
    >
      {fields()}
    </Popover>
  );
}
