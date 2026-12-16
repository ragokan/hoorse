// The lines of the session list other than session rows: a status group's header and "Show more" /
// "Show less". They render in recycled list cells (SessionList), so their own signals reset when the
// cell moves to another line (onRecycle).
import { signal, View } from "nsh";
import type { SidebarStatusGroup, StatusBucket } from "../../../core";
import { fontSizes, Icon, PRESSABLE_FOCUS_RING, StatusGlyph, UiText, cx, sizedValue, sizingClass } from "../../../ui";
import { statusGroupAccessibilityLabel } from "../logic";
import { onRecycle, useSidebar } from "../state";
import { LEADING_WIDTH_CLASS, ROW_GAP_CLASS, ROW_PAD_CLASS } from "./marks";

/** "Show more" / "Show less" at a group's foot, on the rows' title rail. */
export function GroupToggleRow(props: { expanded: boolean; onPress: () => void; testID: string }) {
  return (
    <View
      role="button"
      focusable
      accessibilityLabel={props.expanded ? "Show less" : "Show more"}
      accessibilityState={{ expanded: props.expanded }}
      testID={props.testID}
      class={cx(
        "group mb-0.5 py-2 pr-3 rounded-(--radius-control) flex-row items-center hover:bg-surface-sidebar-hover active:bg-surface2",
        sizingClass("min-h", { touch: 44, pointer: 36 }),
        ROW_PAD_CLASS,
        ROW_GAP_CLASS,
        PRESSABLE_FOCUS_RING.inside,
      )}
      onPress={() => props.onPress()}
    >
      <View class={cx("h-5 items-center justify-center", LEADING_WIDTH_CLASS)}>
        <Icon
          name={props.expanded ? "chevron-up" : "chevron-down"}
          size="sm"
          color="foreground-muted"
          hoverColor="foreground"
        />
      </View>
      <UiText size="base" color="foreground-muted" class="min-w-0 shrink group-hover:text-foreground" numberOfLines={1}>
        {props.expanded ? "Show less" : "Show more"}
      </UiText>
    </View>
  );
}

// ---- by status -------------------------------------------------------------------------------

/**
 * A status group's glyph at rest: the pinned group's is the muted pin; every other group's is its status glyph.
 */
function StatusGroupLeadingVisual(props: { group: SidebarStatusGroup }) {
  return (
    <If when={props.group.key === "pinned"} else={<StatusGlyph bucket={props.group.key as StatusBucket} size={sizedValue(GROUP_GLYPH)} />}>
      <Icon name="pin" size={sizedValue(GROUP_GLYPH)} color="foreground-muted" />
    </If>
  );
}

/** A group header's glyph: 14 pt, 16 on touch. */
const GROUP_GLYPH = { touch: 16, pointer: 14 };

/**
 * A status group's header (the mockup's `.grp`): its glyph (a chevron while hovered), its label and, while collapsed,
 * the group's row count at the right end (meta step, muted, tabular, never under 12 pt). Its label sits 12 pt below
 * the rows above and 6 over its own (36 pt on a pointer; 14 and 6 on touch, at least 44 tall); it collapses the group.
 */
export function StatusGroupHeader(props: { group: SidebarStatusGroup; collapsed: boolean }) {
  const state = useSidebar();
  const prefs = state.core.sidebar;
  const hovered = signal(false);
  onRecycle(
    () => props.group.key,
    () => hovered.set(false),
  );
  return (
    <View
      role="button"
      focusable
      accessibilityLabel={statusGroupAccessibilityLabel(props.group.label, props.collapsed, props.group.nodes.length)}
      accessibilityState={{ expanded: !props.collapsed }}
      testID={`sidebar-status-group-${props.group.key}`}
      class={cx(
        "pb-1.5 rounded-(--radius-control) flex-row items-center gap-2 hover:bg-surface-sidebar-hover active:bg-surface2",
        sizingClass("pt", { touch: 14, pointer: 12 }),
        sizingClass("min-h", { touch: 44, pointer: 0 }),
        sizingClass("px", { touch: 12, pointer: 10 }),
        PRESSABLE_FOCUS_RING.inside,
      )}
      onMouseEnter={() => hovered.set(true)}
      onMouseLeave={() => hovered.set(false)}
      onPress={() => prefs.toggleCollapsed(`status:${props.group.key}`)}
    >
      <View class={cx("shrink-0 items-center justify-center", sizingClass("size", GROUP_GLYPH))}>
        <If when={hovered()} else={<StatusGroupLeadingVisual group={props.group} />}>
          <Icon name={props.collapsed ? "chevron-right" : "chevron-down"} size={sizedValue(GROUP_GLYPH)} color="foreground-muted" />
        </If>
      </View>
      <UiText size="sm" weight="medium" color="foreground-secondary" numberOfLines={1} class="min-w-0 shrink" leading="sm">
        {props.group.label}
      </UiText>
      <If when={props.collapsed}>
        <View class="flex-1" />
        <UiText
          size="meta"
          color="foreground-muted"
          class="shrink-0"
          style={{ fontVariant: ["tabular-nums"], fontSize: Math.max(12, fontSizes().meta) }}
          testID={`sidebar-status-group-count-${props.group.key}`}
        >
          {String(props.group.nodes.length)}
        </UiText>
      </If>
    </View>
  );
}