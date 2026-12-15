import { computed, type JSX, View } from "nsh";
import { textRole, UiText } from "../text";
import { DropdownTrigger } from "./select";
import { Menu, MenuItem } from "./menu";
import { cx } from "./shared";
import { Switch } from "./toggles";

/** A settings section (settings-section.tsx): margin-bottom 24, its header (`SectionHeader`), then the content in a gap of 12. */
export function SettingsSection(props: {
  title: string;
  /** Beside the title (an info tip). */
  info?: JSX.Element;
  /** Right of the header (an action). */
  trailing?: JSX.Element;
  /** No bottom margin. */
  flush?: boolean;
  testID?: string;
  children?: JSX.Element;
}) {
  return (
    <View class={cx(!props.flush && "mb-6")} testID={props.testID}>
      <SectionHeader title={props.title} info={props.info} trailing={props.trailing} />
      <View class="gap-3">{props.children}</View>
    </View>
  );
}

/** The section label (the Ink look, SPEC H2 `t3`): the `section` role (semibold, wide tracking) at the 0.9.0 `sm` step, uppercase in `foreground-muted` (lifted to AA 4.5:1 on surface2 in every theme), 6 pt in and 8 pt above the content. */
export function SectionHeader(props: { title: string; info?: JSX.Element; trailing?: JSX.Element; class?: string }) {
  return (
    <View class={cx("mb-2 ml-1.5 flex-row items-center justify-between gap-2", props.class)}>
      <View class="min-w-0 shrink flex-row items-center gap-2">
        <UiText {...textRole("section")} size="sm" color="foreground-muted" class="shrink uppercase">
          {props.title}
        </UiText>
        {props.info}
      </View>
      {props.trailing}
    </View>
  );
}

/** A group box (the Ink grpbox): `surface1`, a 16 pt radius and a 1 px `borderOverPage` ring (the line as it lands on the page, where the mockup draws it); rows after the first get a top border. Put `SettingsRow`s in it. */
export function SettingsCard(props: { testID?: string; class?: string; role?: "radiogroup" | "image"; accessibilityLabel?: string; children?: JSX.Element }) {
  return (
    <View
      class={cx("overflow-hidden rounded-2xl border border-border-over-page bg-surface1", props.class)}
      testID={props.testID}
      role={props.role}
      accessibilityLabel={props.accessibilityLabel}
    >
      {props.children}
    </View>
  );
}

/**
 * A settings row (components/settings `SettingsRow`): padding 16, label `base` (min basis 160, 12 pt from
 * the control), hint `sm` muted 4 below, error `sm` `status-danger-text`; the control on the right. Inside a
 * `SettingsCard` each row draws a top border, and the card's first child draws none (`first:border-t-0`). A row
 * that follows another element of its container passes `class="border-t-0"` to take its top border off.
 */
export function SettingsRow(props: {
  label: string;
  hint?: string | JSX.Element;
  error?: string | null;
  /** On a compact layout, place the control under the label regardless of its width. */
  stackOnCompact?: boolean;
  /** More classes for the row; `border-t-0` takes its top border off. */
  class?: string;
  testID?: string;
  children?: JSX.Element;
}) {
  // Read once: each read of a JSX prop builds it again.
  const children = computed(() => props.children);
  return (
    <View
      class={cx(
        "flex-row items-center justify-between p-4 max-md:flex-wrap max-md:gap-3 border-t border-border first:border-t-0",
        props.stackOnCompact && "max-md:items-start",
        props.class,
      )}
      testID={props.testID}
    >
      <View class={cx("mr-3 shrink grow basis-[160px]", props.stackOnCompact && "max-md:mr-0 max-md:basis-full")}>
        <UiText size="base" class="min-w-0 shrink">
          {props.label}
        </UiText>
        <If when={props.hint}>
          {typeof props.hint === "string" ? (
            <UiText size="sm" color="foreground-muted" class="mt-1">
              {props.hint}
            </UiText>
          ) : (
            props.hint
          )}
        </If>
        <If when={props.error}>
          <View role="alert">
            <UiText size="sm" color="status-danger-text" class="mt-1">
              {props.error ?? ""}
            </UiText>
          </View>
        </If>
      </View>
      <If when={children()}>
        <View class="max-w-full shrink">{children()}</View>
      </If>
    </View>
  );
}

/** A row with a switch (`SettingsSwitch`). */
export function SettingsSwitch(props: {
  label: string;
  hint?: string;
  value: boolean;
  onChange: (value: boolean) => void;
  disabled?: boolean;
  /** More classes for the row (`border-t-0`: see `SettingsRow`). */
  class?: string;
  testID?: string;
}) {
  return (
    <SettingsRow label={props.label} hint={props.hint} class={props.class} testID={props.testID}>
      <Switch checked={props.value} onChange={props.onChange} disabled={props.disabled} accessibilityLabel={props.label} />
    </SettingsRow>
  );
}

/** A row with a dropdown of options (`SettingsSelect`): an `sm` `DropdownTrigger` and a 220 wide menu, aligned end. */
export function SettingsSelect<V extends string>(props: {
  label: string;
  hint?: string;
  value: V;
  options: readonly { label: string; value: V }[];
  onChange: (value: V) => void;
  disabled?: boolean;
  testID?: string;
}) {
  const selectedLabel = () => props.options.find((o) => o.value === props.value)?.label ?? props.value;
  return (
    <SettingsRow label={props.label} hint={props.hint} stackOnCompact testID={props.testID}>
      <Menu
        align="end"
        width={220}
        trigger={
          <View accessibilityLabel={`${props.label}: ${selectedLabel()}`}>
            <DropdownTrigger label={selectedLabel()} disabled={props.disabled} />
          </View>
        }
      >
        <Each of={props.options as { label: string; value: V }[]} key={(option) => option.value}>
          {(option) => <MenuItem label={option().label} role="menuitemradio" selected={option().value === props.value} onSelect={() => props.onChange(option().value)} />}
        </Each>
      </Menu>
    </SettingsRow>
  );
}
