// History's filter menus: last active (presets or a typed number of days), folder and subagents,
// each an outlined dropdown trigger over a menu of choices with a check column.
import { type Edges, View } from "nsh";
import { isCompact, isNative } from "../../../app";
import { BareInput, DropdownTrigger, editingTextEntry, Menu, MenuItem, UiText } from "../../../ui";
import { dropdownTriggerHitSlop } from "../../../ui/controls/select";
import type { ControlSizing } from "../../../ui/mobile/sizing";
import {
  ageOptions,
  historyAgeDays,
  historyFilters,
  MAX_CUSTOM_AGE_DAYS,
  setHistoryFilters,
  subagentOptions,
  type HistoryFilters,
  type HistoryFolderOption,
} from "../logic/filters";

/**
 * The filter wrapper's press slop: its DropdownTrigger is 32 pt (sm) on a wide layout and 44 compact (md). The press
 * target is this wrapper, so it takes the trigger's vertical lift itself (the trigger's own slop sits inside it).
 */
export function valueFilterHitSlop(compact: boolean, sizing?: ControlSizing): Partial<Edges> {
  return dropdownTriggerHitSlop(compact ? "md" : "sm", sizing);
}

interface FilterOption<Value> {
  value: Value;
  label: string;
}

function ValueFilter<Value extends string>(props: {
  title: string;
  kind: string;
  value: Value;
  options: readonly FilterOption<Value>[];
  onChange: (value: Value) => void;
  displayLabel?: string;
  /** Makes the menu scrollable with a `maxHeight` (the folder filter uses 360). */
  maxHeight?: number;
}) {
  const label = () => props.displayLabel ?? props.options.find((option) => option.value === props.value)?.label ?? props.value;
  return (
    <Menu
      minWidth={240}
      maxHeight={props.maxHeight}
      sheetTitle={props.title}
      testID={`sessions-${props.kind}-filter-menu`}
      compactMode="sheet"
      trigger={
        <View role="button" accessibilityLabel={`${props.title}: ${label()}`} testID={`sessions-${props.kind}-filter-trigger`} hitSlop={valueFilterHitSlop(isCompact())}>
          {/* Trigger size: `size={compact ? "md" : "sm"}`. */}
          <DropdownTrigger label={label()} size={isCompact() ? "md" : "sm"} />
        </View>
      }
    >
      <Each of={props.options} key={(option) => option.value}>
        {(option) => (
          <MenuItem
            label={option().label}
            checkColumn
            selected={props.value === option().value}
            testID={`sessions-${props.kind}-filter-${option().value}`}
            onSelect={() => props.onChange(option().value)}
          />
        )}
      </Each>
    </Menu>
  );
}

/** "Last active older than": presets, or a number of days typed beside the menu. */
export function HistoryAgeFilter() {
  const filters = () => historyFilters();
  const custom = () => filters().age === "custom";
  const days = () => historyAgeDays(filters());
  // The custom row names the days in force, so the trigger reads "Older than 45 days".
  const options = () =>
    ageOptions.map((option) => (option.value === "custom" && custom() ? { ...option, label: `Older than ${filters().ageDays} days` } : option));
  return (
    <View class="flex-row items-center gap-2">
      <ValueFilter
        title="Last active"
        kind="age"
        value={filters().age}
        options={options()}
        onChange={(age: HistoryFilters["age"]) => setHistoryFilters({ age })}
      />
      <If when={custom()}>
        <View class="flex-row items-center gap-1">
          <BareInput
            {...editingTextEntry(isNative)}
            testID="sessions-age-days-input"
            accessibilityLabel="Days since last active"
            value={String(filters().ageDays)}
            keyboardType="number-pad"
            maxLength={String(MAX_CUSTOM_AGE_DAYS).length}
            class="w-14 rounded-(--radius-small) border border-border-over-page bg-surface1 px-2 py-1 text-center"
            onChange={(event) => {
              // Only a whole number of days applies; anything else leaves the last good value.
              const text = event.value.trim();
              const value = Number(text);
              if (/^\d+$/.test(text) && value >= 1 && value <= MAX_CUSTOM_AGE_DAYS) setHistoryFilters({ ageDays: value });
            }}
          />
          <UiText size="base" color="foreground-muted">
            days
          </UiText>
        </View>
      </If>
      <If when={days() === null && custom()}>
        <UiText size="base" color="foreground-muted">
          Enter 1 to 3650
        </UiText>
      </If>
    </View>
  );
}

/** One folder, or all of them; the folders are the ones the current host scope holds. */
export function HistoryFolderFilter(props: { folders: readonly HistoryFolderOption[] }) {
  const options = () => [
    { value: "all", label: "All folders" },
    ...props.folders.map(({ value, label, count }) => ({ value, label: `${label} (${count})` })),
  ];
  const known = () => options().some((option) => option.value === historyFilters().folder);
  return (
    <ValueFilter
      title="Folder"
      kind="folder"
      value={known() ? historyFilters().folder : "all"}
      // A folder that has no sessions left no longer narrows anything the menu can name.
      displayLabel={known() ? undefined : "Folder: none left"}
      maxHeight={360}
      options={options()}
      onChange={(folder: string) => setHistoryFilters({ folder })}
    />
  );
}

/** The subagents menu: hidden by default, shown on request. */
export function HistorySubagentsFilter() {
  const filters = () => historyFilters();
  return (
    <ValueFilter
      title="Subagents"
      kind="subagents"
      value={filters().subagents}
      options={subagentOptions}
      onChange={(subagents: HistoryFilters["subagents"]) => setHistoryFilters({ subagents })}
    />
  );
}
