// The sidebar's top navigation: New session, History, Automations, Machine and Board in a fixed order
// (items the user hid in Settings > Appearance > Sidebar, or with a row's Hide menu, are absent),
// as rows, or as a strip of icon buttons when the window is too short for rows.
import { computed, signal, View, type Edges, type JSX } from "nsh";
import { navigate, route, sidebarOwnsTopLeft } from "../../../app";
import {
  appearanceSettings,
  ContextMenu,
  densityIconSize,
  Icon,
  Kbd,
  MenuItem,
  TOOLTIP_DELAY,
  TooltipContent,
  UiText,
  updateAppearance,
  cx,
  type IconName,
  PRESSABLE_FOCUS_RING,
  sizingClass,
  sizingRadius,
  touchFloorSlop,
} from "../../../ui";
import { boardNavLabel, useBoardNavCount } from "../../board/nav-count";
import { newSessionFromRoute } from "../actions";
import { resolveVisibleSidebarNavItems, setSidebarNavItemVisible, SIDEBAR_NAV_LABELS, type SidebarNavId } from "../nav-visibility";
import { useSidebar } from "../state";
import { keysOf } from "./SessionRow";

/** The rows in their fixed order and their labels (nav-visibility.ts, shared with Settings > Appearance > Sidebar). */
const NAV_LABELS = SIDEBAR_NAV_LABELS;

/** Each row's icon, test id and shown shortcut (`useShortcutKeys`): only New session has one. */
const NAV_ROWS: Record<SidebarNavId, { icon: IconName; testID: string; shortcut: string | null }> = {
  "new-workspace": { icon: "plus", testID: "sidebar-new-agent", shortcut: "session.new" },
  history: { icon: "rotate-ccw-clock", testID: "sidebar-history", shortcut: null },
  automations: { icon: "calendar-clock", testID: "sidebar-automations", shortcut: null },
  "machine-snapshot": { icon: "monitor", testID: "sidebar-machine", shortcut: null },
  board: { icon: "square-kanban", testID: "sidebar-board", shortcut: null },
};

function navActive(id: SidebarNavId): boolean {
  const kind = route().kind;
  if (id === "history") return kind === "history";
  if (id === "automations") return kind === "automations";
  if (id === "machine-snapshot") return kind === "machine";
  if (id === "board") return kind === "board";
  return false;
}

/**
 * `firstRowTrailing` sits at the end of the first row (the strip's end): the compact drawer's close button.
 * `onBeforeNavigate` runs before every row navigates (the drawer closes first).
 */
export function SidebarNavRows(props: {
  layout: "rows" | "strip";
  firstRowTrailing?: () => JSX.Element;
  onBeforeNavigate?: () => void;
}) {
  const state = useSidebar();
  const press = (id: SidebarNavId) => {
    props.onBeforeNavigate?.();
    if (id === "new-workspace") newSessionFromRoute(state);
    else if (id === "history") navigate({ kind: "history" });
    else if (id === "automations") navigate({ kind: "automations" });
    else if (id === "board") navigate({ kind: "board" });
    else navigate({ kind: "machine" });
  };
  // The user's hidden items (Settings > Appearance > Sidebar, or a row's Hide menu): not rendered, no gap.
  // The section collapses entirely when every item is hidden, unless the drawer's close button rides along.
  const visibleItems = computed(() => resolveVisibleSidebarNavItems(appearanceSettings().sidebarNavItems));
  const showNav = computed(() => visibleItems().length > 0 || props.firstRowTrailing !== undefined);
  return (
    <If when={showNav()}>
    <View
      // The mockup's `.nav`: 4 under the Mac's chrome row, 2 over the rows in the phone's drawer (`.drawer .nav`), 8 under
      // a window's own title bar. The compact drawer (under 600 pt) sits 4 under its last row and packs the rows edge to edge.
      class={cx("gap-0 md:gap-px pb-1 md:pb-2.5 border-b border-border", sidebarOwnsTopLeft() ? "pt-1" : sizingClass("pt", { touch: 2, pointer: 8 }))}
      testID="sidebar-nav-rows"
    >
      <If
        when={props.layout === "strip"}
        else={
          <If
            when={visibleItems().length === 0}
            else={
              <Each of={visibleItems()} key={(id) => id}>
                {(id) => (
                  <If when={id() === visibleItems()[0] && props.firstRowTrailing !== undefined} else={<NavRow id={id()} first={id() === visibleItems()[0]} last={id() === visibleItems()[visibleItems().length - 1]} onPress={() => press(id())} />}>
                    <View class="flex-row items-center">
                      <View class="min-w-0 flex-1">
                        <NavRow id={id()} first={id() === visibleItems()[0]} last={id() === visibleItems()[visibleItems().length - 1]} onPress={() => press(id())} />
                      </View>
                      {/* The drawer's 44 pt close X takes 2 pt of negative margin so it does not stretch the 40 pt first row. */}
                      <View class="-my-0.5 shrink-0">{props.firstRowTrailing?.()}</View>
                    </View>
                  </If>
                )}
              </Each>
            }
          >
            <View class="flex-row items-center justify-end">{props.firstRowTrailing?.()}</View>
          </If>
        }
      >
        <View class="flex-row flex-wrap items-center px-2" testID="sidebar-nav-strip">
          <Each of={visibleItems()} key={(id) => id}>
            {(id) => (
              <NavStripButton
                id={id()}
                first={id() === visibleItems()[0]}
                last={id() === visibleItems()[visibleItems().length - 1]}
                onPress={() => press(id())}
              />
            )}
          </Each>
          <If when={props.firstRowTrailing !== undefined}>
            <View class="ml-auto">{props.firstRowTrailing?.()}</View>
          </If>
        </View>
      </If>
    </View>
    </If>
  );
}

function shortcutKeys(id: SidebarNavId): string[] | undefined {
  const action = NAV_ROWS[id].shortcut;
  return action ? keysOf(action) : undefined;
}

/** A row's inset from the sidebar's sides: the session list's, 8 pt (10 on touch). */
const NAV_ROW_INSET_CLASS = sizingClass("px", { touch: 10, pointer: 8 });

/** Hides one item (saved as sidebarNavItems): its shortcut keeps working, the row is simply gone. */
function hideNavItem(id: SidebarNavId) {
  updateAppearance({ sidebarNavItems: setSidebarNavItemVisible(appearanceSettings().sidebarNavItems, id, false) });
}

/** A row: 30 pt on the Mac (44 on touch; 40 in the compact drawer, 2 pt of vertical slop lifting its press area to 44). */
const NAV_ROW_CLASS = cx(
  "flex-row items-center active:bg-surface2",
  sizingClass("min-h", { touch: 44, pointer: 30 }),
  "max-md:min-h-[40px]",
  sizingRadius({ touch: "container", pointer: "control" }),
  PRESSABLE_FOCUS_RING.inside,
);
const NAV_ROW_CONTENT_CLASS = cx(
  "min-w-0 flex-1 flex-row items-center",
  sizingClass("gap", { touch: 14, pointer: 10 }),
  sizingClass("px", { touch: 12, pointer: 10 }),
);

/** A nav row: book (450), `foreground-secondary` with a muted icon, `foreground` while hovered or active. New session is no exception. */
/**
 * A nav row's press slop: its 2 pt above and below, on the outer sides only. The rows are 40 pt and stacked with no gap, so an
 * inner side would reach the neighbour's frame: the shared side takes none. No slop without the compact floor (`undefined`).
 */
export function navRowHitSlop(first: boolean, last: boolean, slop: number | undefined): Partial<Edges> | undefined {
  if (slop === undefined) return undefined;
  return { top: first ? slop : 0, bottom: last ? slop : 0 };
}

function NavRow(props: { id: SidebarNavId; first: boolean; last: boolean; onPress: () => void }) {
  const hovered = signal(false);
  const active = () => navActive(props.id);
  const strong = () => hovered() || active();
  const label = () => NAV_LABELS[props.id];
  // Board's Needs you count, read while the row is mounted (a hidden row reads nothing). The row draws no number, as
  // the strip draws no badge: the count is in its label and tooltip.
  const boardCount = props.id === "board" ? useBoardNavCount() : () => null;
  const spoken = () => boardNavLabel(label(), boardCount());
  // The compact drawer's 40 pt row reaches the 44 pt touch floor with 2 pt above and below (the strip's rule).
  const slop = touchFloorSlop(40);
  return (
    <View class={NAV_ROW_INSET_CLASS}>
      <ContextMenu
        testID={"sidebar-nav-context-" + props.id}
        items={<MenuItem label={"Hide " + label()} testID={"sidebar-nav-hide-" + props.id} onSelect={() => hideNavItem(props.id)} />}
      >
      <View
        role="button"
        focusable
        accessibilityLabel={spoken()}
        accessibilityState={{ selected: active() }}
        testID={NAV_ROWS[props.id].testID}
        class={cx(NAV_ROW_CLASS, (hovered() || active()) && "bg-surface-sidebar-hover")}
        tooltip={boardCount() ? <TooltipContent label={spoken()} placement="bottom" offset={4} delay={TOOLTIP_DELAY.row} /> : undefined}
        hitSlop={navRowHitSlop(props.first, props.last, slop)}
        onMouseEnter={() => hovered.set(true)}
        onMouseLeave={() => hovered.set(false)}
        onPress={() => props.onPress()}
      >
        <View class={NAV_ROW_CONTENT_CLASS}>
          <Icon name={NAV_ROWS[props.id].icon} size={densityIconSize("md")} color={strong() ? "foreground" : "foreground-muted"} />
          <UiText
            size="base"
            weight="book"
            color={strong() ? "foreground" : "foreground-secondary"}
            numberOfLines={1}
            class="min-w-0 shrink"
          >
            {label()}
          </UiText>
        </View>
        <If when={hovered() ? shortcutKeys(props.id) : undefined}>
          {(keys) => (
            <View class="shrink-0 flex-row items-center gap-1 pr-2">
              <Kbd keys={keys()} />
            </View>
          )}
        </If>
      </View>
      </ContextMenu>
    </View>
  );
}

function NavStripButton(props: { id: SidebarNavId; first: boolean; last: boolean; onPress: () => void }) {
  const active = () => navActive(props.id);
  // Board's button draws no badge (no room for text, and no dot): its count goes in the tooltip and label.
  const boardCount = props.id === "board" ? useBoardNavCount() : () => null;
  const label = () => boardNavLabel(NAV_LABELS[props.id], boardCount());
  // Clear above and below; horizontally only the first (left) and last (right) buttons have a free side.
  const slop = touchFloorSlop(28);
  return (
    <ContextMenu
      testID={"sidebar-nav-context-" + props.id}
      items={<MenuItem label={"Hide " + NAV_LABELS[props.id]} testID={"sidebar-nav-hide-" + props.id} onSelect={() => hideNavItem(props.id)} />}
    >
    <View
      role="button"
      focusable
      accessibilityLabel={label()}
      accessibilityState={{ selected: active() }}
      testID={NAV_ROWS[props.id].testID}
      class={cx(
        "group size-7 shrink-0 items-center justify-center rounded-(--radius-control) hover:bg-surface-sidebar-hover active:bg-surface2",
        PRESSABLE_FOCUS_RING.inside,
        active() && "bg-surface-sidebar-hover",
      )}
      hitSlop={slop === undefined ? undefined : { top: slop, bottom: slop, left: props.first ? slop : 0, right: props.last ? slop : 0 }}
      tooltip={
        <TooltipContent label={label()} keys={shortcutKeys(props.id)} placement="bottom" offset={8} delay={TOOLTIP_DELAY.toolbar} />
      }
      onPress={() => props.onPress()}
    >
      <Icon name={NAV_ROWS[props.id].icon} size="md" color={active() ? "foreground" : "foreground-muted"} hoverColor="foreground" />
    </View>
    </ContextMenu>
  );
}