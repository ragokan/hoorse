import { computed, type Edges, effect, type JSX, reduceMotion, Scroll, signal, untracked, View, type ViewRef } from "nsh";
import { Tab as BaseTab, Tabs as BaseTabs } from "nsh/base";
import { Icon, type IconName } from "../icons/Icon";
import { UiText } from "../text";
import { ContextMenu } from "./menu";
import { cx } from "./shared";
import { verticalHitSlop } from "./hit-slop";
import { controlSizing, type ControlSizing } from "../mobile/sizing";
import { type StatusBucket, StatusIcon } from "./status";
import { TooltipContent } from "./tooltip";

export interface TabItem {
  id: string;
  label: string;
  icon?: IconName;
  /** Custom leading glyph (a file icon, an agent mark) in place of `icon`. */
  leading?: JSX.Element;
  /** Content after the label (a count pill); nothing for a tab without it. */
  trailing?: JSX.Element;
  /** A 6 pt success dot on the glyph (`unread`, not shown on the active tab; `<testID>-unread`). */
  unread?: boolean;
  /**
   * The glyph's activity mark (`statusBucket` through `PanelTabIcon`'s `StatusIcon`):
   * the running ring, a dot (failed, usage limited, attention) or the needs-input alert at its bottom-right corner,
   * knocked out of the tab's surface (`surface2` active, else `surface-sidebar`); `<testID>-icon-mark`.
   */
  status?: StatusBucket | null;
  /** Shows a close cross on hover; always on iOS and Android and in the compact layout (tab-row.tsx `showClose`). */
  closable?: boolean;
  /** Full title in the tooltip (default `label`). */
  tooltip?: string;
  /** `false`: no context menu on this tab when the row has `tabMenu` (non-file tabs). */
  menu?: boolean;
  testID?: string;
}

export interface TabsProps {
  tabs: readonly TabItem[];
  selected: string;
  onSelect: (id: string) => void;
  onClose?: (id: string) => void;
  /** After the tabs (a "+" button), never scrolled away. */
  actions?: JSX.Element;
  /**
   * A tab's context menu items (`MenuItem`s, made on each opening), opened by a right click, Control-click or
   * Shift+F10 on the tab (tab-row.tsx's `FileTabContextMenu`). A tab with `menu: false` has none.
   */
  tabMenu?: (tab: TabItem) => JSX.Element;
  /** The tab menu's fixed width (`ContextMenu` `width`). */
  tabMenuWidth?: number;
  accessibilityLabel?: string;
  testID?: string;
  /** Whose tabs these are (a panel's scope): another owner's selected tab is in view without motion. */
  owner?: string;
  /** Counts the owner's openings: a new one brings the selected tab into view again. */
  opened?: number;
}

/**
 * The side panel's tab row: a horizontal strip, gap 4, padding-left 8; tabs 28
 * tall, max width 220, padding-x 8, radius 6, gap 4; the active tab `surface2` with a `foreground` label,
 * others `foreground-muted`; a 20 pt trailing slot for close (radius 2, on hover, with 4 pt of hit slop; always
 * shown on iOS, Android and in the compact layout); tooltips after 400 ms.
 */
/** A tab's height (its class is `h-7`). Its vertical sides lift to the 44 pt floor on touch (8 a side); the pointer keeps none. */
const TAB_HEIGHT = 28;
export function tabHitSlop(sizing: ControlSizing = controlSizing()): Partial<Edges> {
  return verticalHitSlop(TAB_HEIGHT, sizing);
}

/**
 * The close X is a 20 pt box inside its tab: on touch it takes 12 pt a side vertically (to 44) and keeps its 4 pt
 * sideways; the pointer keeps its 4 pt on every side.
 */
export function tabCloseHitSlop(sizing: ControlSizing = controlSizing()): number | Partial<Edges> {
  if (sizing !== "touch") return 4;
  return { ...verticalHitSlop(20, sizing), left: 4, right: 4 };
}

export function Tabs(props: TabsProps) {
  // Read once: each read of a JSX prop builds it again.
  const actions = computed(() => props.actions);
  // The selected tab comes into view when the selection changes, and again as it grows (a title that arrives)
  // until the user scrolls. Nothing else scrolls the strip, so the user's own scroll stays. A hidden strip
  // measures 0 and drops a reveal, so it waits until the strip shows.
  const width = signal(0);
  let revealed = "";
  let onScreen: string | undefined;
  let following = false;
  const reveal = (tab: ViewRef | undefined, animated: boolean) => {
    following = true;
    tab?.reveal({ horizontal: "nearest", vertical: "nearest", animated: animated && !untracked(reduceMotion) });
  };
  return (
    <View class="min-w-0 flex-row items-center">
      <Scroll
        horizontal
        class="min-w-0 shrink grow-0"
        contentClass="flex-row items-center gap-1 pl-2 pr-1"
        scrollbar={false}
        onLayout={(event) => width.set(event.bounds.size.width)}
        onScrollDragStart={() => (following = false)}
        onWheel={() => (following = false)}
      >
        <BaseTabs accessibilityLabel={props.accessibilityLabel} testID={props.testID} class="flex-row items-center gap-1" orientation="horizontal">
          {/* Keyed by id: a tab whose label, unread or status changes keeps its row (its hover, its ring's turn). */}
          <Each of={props.tabs as TabItem[]} key={(tab: TabItem) => tab.id}>
            {(tab) => {
              const active = computed(() => tab().id === props.selected);
              let node: ViewRef | undefined;
              let shownWidth = 0;
              let lastWidth = 0;
              effect(() => {
                if (!active()) return;
                const owner = props.owner ?? "";
                const selection = `${owner}\n${untracked(tab).id}\n${props.opened ?? 0}`;
                if (width() === 0) {
                  onScreen = undefined;
                  return;
                }
                // A strip that just appeared (mounted, shown again, another owner's) is already in place.
                const moving = onScreen === owner;
                onScreen = owner;
                if (selection === revealed) return;
                revealed = selection;
                reveal(node, moving);
              });
              // Each tab is its own subtree (the menu wraps it), so a drag-to-reorder layer can wrap it the same way.
              const tabElement = () => (
                <BaseTab
                  ref={(view: ViewRef) => (node = view)}
                  selected={active()}
                  testID={tab().testID}
                  accessibilityLabel={!active() && tab().unread ? `${tab().label}, unread` : tab().label}
                  tooltip={<TooltipContent label={tab().tooltip ?? tab().label} placement="bottom" offset={8} delay={400} maxWidth={720} />}
                  class={cx(
                    "group relative h-7 max-w-[220px] flex-row items-center gap-1 rounded-(--radius-small) px-2 selected:bg-surface2",
                    tab().closable && "pr-6",
                  )}
                  hitSlop={tabHitSlop()}
                  onLayout={(event) => {
                    // A hidden tab measures 0: what it grew by meanwhile is revealed as it shows, without motion.
                    const next = event.bounds.size.width;
                    if (shownWidth > 0 && next > shownWidth && following && active()) reveal(node, lastWidth > 0);
                    lastWidth = next;
                    shownWidth = next || shownWidth;
                  }}
                  onPress={() => {
                    // A press on the selected tab changes nothing, so a cut one is brought into view here.
                    if (active()) reveal(node, true);
                    props.onSelect(tab().id);
                  }}
                >
                  <View class="relative shrink-0">
                    <StatusIcon
                      bucket={tab().status ?? null}
                      backdrop={active() ? "surface2" : "surface-sidebar"}
                      testID={tab().testID ? `${tab().testID}-icon` : undefined}
                    >
                      {tab().leading ?? (tab().icon ? <Icon name={tab().icon!} size={14} color={active() ? "foreground" : "foreground-muted"} /> : null)}
                    </StatusIcon>
                    <If when={!active() && tab().unread}>
                      <View
                        class={cx("absolute -right-0.5 -top-0.5 size-1.5 rounded-(--radius-round) border bg-status-dot-success", active() ? "border-surface2" : "border-surface-sidebar")}
                        testID={tab().testID ? `${tab().testID}-unread` : undefined}
                      />
                    </If>
                  </View>
                  {/* No `control`: a BookTextProvider wrapper (the side panel's tab rows) lifts this label to 500; unwrapped Tabs keep 400. */}
                  <UiText size="base" color={active() ? "foreground" : "foreground-muted"} numberOfLines={1} class="min-w-0 shrink">
                    {tab().label}
                  </UiText>
                  <If when={tab().trailing}>{(trailing) => trailing()}</If>
                  <If when={tab().closable}>
                    <View class="absolute bottom-0 right-1 top-0 w-5 items-center justify-center">
                      <View
                        role="button"
                        accessibilityLabel={`Close ${tab().label}`}
                        testID={tab().testID ? `${tab().testID}-close` : undefined}
                        class="absolute size-5 items-center justify-center rounded-(--radius-legacy-2) opacity-0 group-hover:opacity-100 max-md:opacity-100 ios:opacity-100 android:opacity-100 hover:bg-interaction-highlight"
                        hitSlop={tabCloseHitSlop()}
                        onPress={() => props.onClose?.(tab().id)}
                      >
                        <Icon name="x" size={12} color="foreground-muted" />
                      </View>
                    </View>
                  </If>
                </BaseTab>
              );
              return (
                <If when={props.tabMenu && tab().menu !== false} else={tabElement()}>
                  <ContextMenu
                    items={props.tabMenu!(tab())}
                    width={props.tabMenuWidth}
                    testID={tab().testID ? `${tab().testID}-menu` : undefined}
                  >
                    {tabElement()}
                  </ContextMenu>
                </If>
              );
            }}
          </Each>
        </BaseTabs>
      </Scroll>
      <If when={actions()}>
        <View class="shrink-0 pr-1">{actions()}</View>
      </If>
    </View>
  );
}