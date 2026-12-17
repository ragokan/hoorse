import { computed, type Edges, type JSX, signal, untracked, View } from "nsh";
import { Combobox as BaseCombobox, Select as BaseSelect, type SelectEntry } from "nsh/base";
import { Icon, type IconName } from "../icons/Icon";
import { lineHeight, textSize, UiText } from "../text";
import { BUTTON_HEIGHT, type ButtonSize } from "./button";
import { verticalHitSlop } from "./hit-slop";
import { controlSizing, type ControlSizing } from "../mobile/sizing";
import { ComboboxPopover } from "./combobox-popover";
import { cx, FOCUS_RING } from "./shared";
import { Spinner } from "./spinner";
import { HideTooltipsWhile, popupOpenState } from "./tooltip";
import { SHEET_BACKDROP_CLASS, SHEET_SURFACE_CLASS } from "../mobile/bottom-sheet";
import { pickerSheetMaxHeight, selectPresentsAsPopup } from "../mobile/presentation";

/** `popupClass` for the list that shows: the popup's surface on desktops, the picker sheet on phones and tablets. */
function listPopupClass(popupClass: string): string {
  return selectPresentsAsPopup() ? popupClass : SHEET_SURFACE_CLASS;
}

export interface SelectOption {
  value: string;
  label: string;
  /** Shown after the label, `sm` muted (`ComboboxItem` description). */
  description?: string;
  /** Show the description under the label instead of after it (the mode and thinking menus). */
  descriptionBelow?: boolean;
  disabled?: boolean;
  /** A leading glyph in a 16 pt slot (`directory` / `file` kinds use folder / file). */
  icon?: IconName;
  /** Any leading element in the 16 pt slot, in place of `icon` (a project icon, a host dot, a `foreground` glyph). */
  leading?: JSX.Element;
  group?: string;
  /** The row's test id (over the select's `optionTestID`). */
  testID?: string;
}

/**
 * The combobox popup: `surface0`, 1 px `border`, radius 8, shadow md,
 * max height 400, rows inside 4 pt of vertical padding. No motion: the desktop combobox shows at once
 * once placed.
 */
export const LIST_POPUP_CLASS = "bg-surface0 border border-border rounded-(--radius-legacy-8) shadow-md max-h-[400px] overflow-hidden";
export const POPUP_STARTING_CLASS = "opacity-0 scale-[0.97]";

/**
 * Rows (`comboboxItem`): min 36, padding 12×8, `surface1` when hovered, pressed or highlighted. `nsh/base`
 * wraps what `renderItem` draws in a view of its own, so the row is a column that stretches that view across
 * it: the drawn content (`ListRow`, a flex row with gap 8) then spans the row and its check reaches the end.
 */
export const LIST_ITEM_CLASS = "group min-h-9 justify-center px-3 py-2 hover:bg-surface1 active:bg-surface1 focus:bg-surface1 disabled:opacity-55";

/** A row: optional 16 pt leading glyph, the label (`base`) with its description (`sm` muted), a check when selected. */
export function ListRow(props: {
  label: string;
  description?: string;
  descriptionBelow?: boolean;
  icon?: IconName;
  /** Any leading element in the 16 pt slot, in place of `icon`. */
  leading?: JSX.Element;
  trailing?: JSX.Element;
  testID?: string;
}) {
  // Read once: each read of a JSX prop builds it again.
  const leading = computed(() => props.leading);
  // nsh/base wraps the rendered row in a column: lay the row out in one flex row of its own.
  return (
    <View class="min-w-0 flex-1 flex-row items-center gap-2" testID={props.testID}>
      <If when={leading()} else={
        <If when={props.icon}>
          {(icon) => (
            <View class="w-4 items-center justify-center">
              <Icon name={icon()} size={16} color="foreground-muted" />
            </View>
          )}
        </If>
      }>
        <View class="w-4 items-center justify-center">{leading()}</View>
      </If>
      <View class={cx("min-w-0 flex-1 shrink", props.description && !props.descriptionBelow && "flex-row items-baseline gap-2")}>
        <UiText size="base" numberOfLines={1} class="shrink-0">
          {props.label}
        </UiText>
        <If when={props.description}>
          <UiText size="sm" color="foreground-muted" numberOfLines={1} class={cx("shrink", props.descriptionBelow && "mt-0.5")}>
            {props.description}
          </UiText>
        </If>
      </View>
      <View class="ml-auto flex-row items-center gap-1">
        <View class="w-4 items-center justify-center opacity-0 group-selected:opacity-100" testID="list-row-check">
          <Icon name="check" size={16} color="foreground-muted" />
        </View>
        {props.trailing}
      </View>
    </View>
  );
}

export interface SelectTriggerProps {
  label: string;
  placeholder?: boolean;
  size?: "sm" | "md";
  loading?: boolean;
  disabled?: boolean;
  /** Press area outside the trigger frame (a small button on touch: the 32 pt trigger reaches 44). */
  hitSlop?: number | Partial<Edges>;
}

/**
 * The select field's trigger (`SelectFieldTrigger`): `surface2`, field geometry, the control states
 * (`surface3` on hover, open / focused / pressed ring), the label `foreground` (placeholder muted), a 16 pt muted
 * chevron, an optional 14 pt spinner.
 */
export function SelectTrigger(props: SelectTriggerProps) {
  const size = () => props.size ?? "md";
  return (
    <View
      class={cx(
        "flex-row items-center gap-2 bg-surface2 border border-transparent",
        size() === "sm" ? "min-h-8 px-3 rounded-(--radius-small)" : "min-h-11 px-4 rounded-(--radius-control)",
        "hover:bg-surface3 active:outline-2 active:outline-accent active:outline-offset-1",
        "focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-1",
        "aria-expanded:outline-2 aria-expanded:outline-accent aria-expanded:outline-offset-1",
        props.disabled && "opacity-50",
      )}
      hitSlop={selectTriggerHitSlop(size(), props.hitSlop)}
    >
      <UiText
        size="base"
        leading="base"
        color={props.placeholder ? "foreground-muted" : "foreground"}
        numberOfLines={1}
        class="min-w-0 shrink grow basis-auto"
      >
        {props.label}
      </UiText>
      <If when={props.loading}>
        <View class="w-4 shrink-0 items-center">
          <Spinner size={14} color="foreground-muted" />
        </View>
      </If>
      <Icon name="chevron-down" size={16} color="foreground-muted" />
    </View>
  );
}

export interface SelectProps {
  options: readonly SelectOption[];
  value: string | null;
  onChange: (value: string) => void;
  placeholder?: string;
  /** What the choice is about, for screen readers. */
  accessibilityLabel: string;
  size?: "sm" | "md";
  disabled?: boolean;
  loading?: boolean;
  /** A search field above the rows (`searchable`). */
  searchable?: boolean;
  searchPlaceholder?: string;
  /** Shown when nothing matches. */
  emptyText?: string;
  /** A custom trigger (e.g. `DropdownTrigger`, a toolbar pill, a badge) in place of the field trigger. */
  trigger?: JSX.Element;
  testID?: string;
  searchTestID?: string;
  /** Press area outside the trigger frame (a small button on touch: the 32 pt trigger reaches 44). */
  hitSlop?: number | Partial<Edges>;
  /** Each row's test id, by value (on the drawn row). */
  optionTestID?: (value: string) => string;
  /** The side of the trigger the list opens on (default `nsh/base`'s: below); `top` for the composer's toolbar (`desktopPlacement="top-start"`). */
  placement?: "top" | "bottom" | "left" | "right";
  /** How it lines up with the trigger (default `nsh/base`'s). */
  align?: "start" | "center" | "end";
  /** Distance kept from the window's edges (default `nsh/base`'s). */
  margin?: number;
  /** The popup's minimum width, border included (e.g. 200). */
  popupMinWidth?: number;
  /** Open (controlled), with `onOpenChange`. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /**
   * The title of its picker on iOS and Android. A titled
   * select is a combobox there: a sheet titled `title` in the compact layout (60 %
   * and 90 %, the search in its header), a popover at the trigger on a wide iPad. Option groups aren't drawn
   * there. The desktops keep the list popup. Read when it is made.
   */
  title?: string;
}

/** The select control: the field trigger and the combobox list. Wrap it in `FormField` for a label. */
export function Select(props: SelectProps) {
  if (untracked(() => props.title) !== undefined && !selectPresentsAsPopup()) return <TitledSelect {...props} />;
  const byValue = computed(() => new Map(props.options.map((o) => [o.value, o])));
  const items = computed(() => props.options.map((o) => ({ value: o.value, title: o.label, disabled: o.disabled, group: o.group })));
  const selected = () => (props.value == null ? undefined : byValue().get(props.value));
  const tooltipState = popupOpenState(() => props.open);
  return (
    <BaseSelect
      items={items()}
      value={props.value}
      onChange={(e) => {
        if (e.value != null) props.onChange(e.value);
      }}
      accessibilityLabel={props.accessibilityLabel}
      disabled={props.disabled}
      searchable={props.searchable}
      searchPlaceholder={props.searchPlaceholder ?? "Search…"}
      searchAccessibilityLabel={props.searchPlaceholder}
      searchTestID={props.searchTestID}
      testID={props.testID}
      open={props.open}
      onOpenChange={(e) => {
        tooltipState.heard(e.open);
        props.onOpenChange?.(e.open);
      }}
      onClose={() => tooltipState.heard(false)}
      placement={props.placement}
      align={props.align}
      offset={4}
      margin={props.margin}
      cover={false}
      popupClass={listPopupClass(LIST_POPUP_CLASS)}
      popupStyle={
        selectPresentsAsPopup()
          ? (props.popupMinWidth ? { minWidth: props.popupMinWidth } : undefined)
          : { maxHeight: pickerSheetMaxHeight() }
      }
      backdropClass={SHEET_BACKDROP_CLASS}
      listClass="py-1"
      itemClass={LIST_ITEM_CLASS}
      groupClass="px-3 pt-2 pb-1"
      searchClass={cx("px-3 py-3 bg-surface1 border-b border-border text-foreground placeholder:text-foreground-muted", textSize.base)}
      empty={
        <UiText size="base" color="foreground-muted" class="px-3 py-2">
          {props.emptyText ?? "No results"}
        </UiText>
      }
      renderItem={(entry: SelectEntry) => {
        const o = byValue().get(entry.value);
        return (
          <ListRow
            label={entry.title}
            description={o?.description}
            descriptionBelow={o?.descriptionBelow}
            icon={o?.icon}
            leading={o?.leading}
            testID={o?.testID ?? props.optionTestID?.(entry.value)}
          />
        );
      }}
      renderGroup={(g) => (
        <UiText size="sm" color="foreground-muted">
          {g.title}
        </UiText>
      )}
      trigger={
        <HideTooltipsWhile when={tooltipState.open()}>
          {props.trigger ?? (
            <SelectTrigger
              label={selected()?.label ?? props.placeholder ?? ""}
              placeholder={!selected()}
              size={props.size}
              loading={props.loading}
              disabled={props.disabled}
              hitSlop={props.hitSlop}
            />
          )}
        </HideTooltipsWhile>
      }
    />
  );
}

/**
 * A titled `Select` on iOS and Android: the trigger, a button labelled "<label> (<value>)", opens
 * `ComboboxPopover` titled `title`; "Loading..." stands for the rows while `loading` has none. Disabled, it
 * doesn't open.
 */
function TitledSelect(props: SelectProps) {
  const selected = () => (props.value == null ? undefined : props.options.find((option) => option.value === props.value));
  const display = () => selected()?.label ?? props.placeholder ?? "";
  const ownOpen = signal(false);
  const open = () => !props.disabled && (props.open ?? ownOpen());
  const setOpen = (next: boolean) => {
    if (next && props.disabled) return;
    ownOpen.set(next);
    props.onOpenChange?.(next);
  };
  return (
    <ComboboxPopover
      trigger={
        <View role="button" accessibilityLabel={`${props.accessibilityLabel} (${display()})`} hitSlop={props.trigger ? props.hitSlop : selectTriggerHitSlop(props.size ?? "md", props.hitSlop)} testID={props.testID}>
          {props.trigger ?? (
            <SelectTrigger
              label={display()}
              placeholder={!selected()}
              size={props.size}
              loading={props.loading}
              disabled={props.disabled}
            />
          )}
        </View>
      }
      title={props.title}
      options={props.options}
      value={props.value}
      onSelect={(value) => props.onChange(value)}
      open={open()}
      onOpenChange={setOpen}
      searchable={props.searchable === true}
      searchPlaceholder={props.searchPlaceholder}
      searchTestID={props.searchTestID}
      emptyText={props.loading && props.options.length === 0 ? "Loading..." : props.emptyText}
      optionTestID={props.optionTestID}
      placement={props.placement}
      align={props.align}
      margin={props.margin}
      minWidth={props.popupMinWidth}
      testID={props.testID ? `${props.testID}-picker` : undefined}
    />
  );
}

/** A dropdown trigger's press slop: its button height lifted to the press floor vertically (6 pt on the 32 pt sm, 7 on the 30 pt xs); none on a pointer, and none at md, which is already 44. */
export function dropdownTriggerHitSlop(size: ButtonSize = "sm", sizing: ControlSizing = controlSizing()): Partial<Edges> {
  return verticalHitSlop(BUTTON_HEIGHT[size], sizing);
}

/**
 * A select trigger's press slop: a sm trigger (32 pt) lifts its vertical sides to 44 on touch, as the dropdown trigger does;
 * md is 44 already, and a caller's own slop wins (a gap cap, or a trigger whose frame is taller).
 */
export function selectTriggerHitSlop(size: "sm" | "md", hitSlop?: number | Partial<Edges>, sizing: ControlSizing = controlSizing()): number | Partial<Edges> {
  return hitSlop ?? dropdownTriggerHitSlop(size, sizing);
}

export interface DropdownTriggerProps {
  label: string;
  size?: ButtonSize;
  leading?: JSX.Element;
  disabled?: boolean;
  /** Press area outside the trigger frame; by default the size's vertical floor lift (touch only). */
  hitSlop?: number | Partial<Edges>;
}

/**
 * An outlined button-shaped trigger with a chevron: `border-accent` 1 px, button
 * geometry (default `sm`), label `foreground`, chevron at the button icon size, muted, nudged 1 pt down.
 */
export function DropdownTrigger(props: DropdownTriggerProps) {
  const size = () => props.size ?? "sm";
  const geometry = {
    xs: "min-h-[30px] px-3 rounded-(--radius-legacy-12)",
    sm: "min-h-8 px-3 rounded-(--radius-legacy-12)",
    md: "min-h-11 px-4 rounded-(--radius-legacy-12)",
  } as const;
  const iconSize = { xs: 12, sm: 14, md: 16 } as const;
  return (
    <View
      class={cx(
        "flex-row items-center gap-2 border border-border-accent bg-transparent active:opacity-85",
        geometry[size()],
        props.disabled && "opacity-50",
        FOCUS_RING,
      )}
      hitSlop={props.hitSlop ?? dropdownTriggerHitSlop(size())}
    >
      {props.leading}
      <UiText size={size() === "xs" ? "sm" : "base"} numberOfLines={1} class="shrink">
        {props.label}
      </UiText>
      <View class="translate-y-px">
        <Icon name="chevron-down" size={iconSize[size()]} color="foreground-muted" />
      </View>
    </View>
  );
}

export interface ComboboxProps {
  options: readonly SelectOption[];
  /** Selected values (one unless `multiple`). */
  value: string[];
  onChange: (value: string[]) => void;
  multiple?: boolean;
  placeholder?: string;
  accessibilityLabel: string;
  testID?: string;
  inputTestID?: string;
}

/**
 * A searchable list in the combobox look: typing filters the rows; the input sits in a
 * field chrome; rows, popup and check are `Select`'s.
 */
export function Combobox(props: ComboboxProps) {
  const byValue = computed(() => new Map(props.options.map((o) => [o.value, o])));
  const items = computed(() => props.options.map((o) => ({ value: o.value, title: o.label, disabled: o.disabled, group: o.group })));
  return (
    <BaseCombobox
      items={items()}
      value={props.value}
      multiple={props.multiple}
      onChange={(e) => props.onChange(e.value)}
      placeholder={props.placeholder}
      accessibilityLabel={props.accessibilityLabel}
      testID={props.testID}
      inputTestID={props.inputTestID}
      offset={4}
      class={cx(
        "flex-row items-center gap-2 bg-surface2 border border-transparent hover:bg-surface3",
        "focus-within:outline-2 focus-within:outline-accent focus-within:outline-offset-1",
        "min-h-11 px-4 rounded-(--radius-control)",
      )}
      inputClass={cx("min-w-0 flex-1 p-0 text-foreground placeholder:text-foreground-muted", textSize.base, lineHeight.base)}
      popupClass={listPopupClass(LIST_POPUP_CLASS)}
      popupStyle={selectPresentsAsPopup() ? undefined : { maxHeight: pickerSheetMaxHeight() }}
      backdropClass={SHEET_BACKDROP_CLASS}
      listClass="py-1"
      itemClass={LIST_ITEM_CLASS}
      triggerButton={<Icon name="chevron-down" size={16} color="foreground-muted" />}
      empty={
        <UiText size="base" color="foreground-muted" class="px-3 py-2">
          No results
        </UiText>
      }
      renderItem={(entry: SelectEntry) => {
        const o = byValue().get(entry.value);
        return <ListRow label={entry.title} description={o?.description} descriptionBelow={o?.descriptionBelow} icon={o?.icon} />;
      }}
    />
  );
}