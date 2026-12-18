// The Board's section in the sidebar (PLAN-v2 §1.8, §1.16 #8 and #21): up to three Needs you items above the sessions,
// with counts and reasons as text and no needs dot. On by default; it shows only while something needs you, and its header's
// menu hides it (Sources › This device brings it back). It reads `board.mine` on the nav row's 5-minute poll, which dedupes
// with the row's, so it doesn't depend on the Board row showing.
import { computed, untracked, View, type Accessor, type JSX } from "nsh";
import { navigate, pollWhileAppDataActive, route } from "../../../app";
import { sidebarOpen } from "../../../app/layout/panel-state";
import { describeCompactTimeAgo, nowMinute, useCore } from "../../../core";
import {
  ContextMenu,
  cx,
  Icon,
  MenuItem,
  PRESSABLE_FOCUS_RING,
  sizedValue,
  sizingClass,
  sizingRadius,
  stepLineHeight,
  UiText,
} from "../../../ui";
import { LEADING_WIDTH_CLASS, ROW_GAP_CLASS, ROW_PAD_CLASS } from "../../sidebar/components/marks";
import { needsYouText, repoName, type MineItem } from "../mine";
import { kindGlyph } from "../mine/row";
import { boardPrefs, updateBoardPrefs } from "../prefs";
import { sessionsByRef } from "../sessions";
import { BOARD_NAV_POLL_MS, boardReaderHost, mineReading, readMineIfOlder } from "../store";
import { sidebarModel, sidebarReason, sidebarSummary, type SidebarModel } from "./model";

const TABULAR = { fontVariant: ["tabular-nums" as const] };
/** The session list's side padding (SessionList's `CONTENT_INSET`), which the section's rule runs past to the sidebar's edges. */
const LIST_INSET = { touch: 10, pointer: 8 };
/** A header glyph: 14 pt, 16 on touch (the status groups' header). */
const HEADER_GLYPH = { touch: 16, pointer: 14 };

/** The section's content while it shows (tracked); null where it stays out of the sidebar. Polls with the nav row. */
function useSectionModel(): Accessor<SidebarModel | null> {
  const core = useCore();
  const host = computed(() => boardReaderHost(core));
  const on = () => boardPrefs().sidebarSection;
  pollWhileAppDataActive(
    () => {
      const reader = untracked(host);
      return reader ? readMineIfOlder(reader, BOARD_NAV_POLL_MS) : undefined;
    },
    BOARD_NAV_POLL_MS,
    { actively: true, when: () => on() && host() !== null && sidebarOpen() },
  );
  const index = computed(() => sessionsByRef(core));
  return computed(() => (on() ? sidebarModel(mineReading(host()?.id ?? null), index()) : null));
}

/** `onBeforeNavigate` runs before a row navigates: the compact drawer closes first. */
export function BoardSidebarSection(props: { onBeforeNavigate?: () => void }) {
  const model = useSectionModel();
  const open = (item?: string) => {
    props.onBeforeNavigate?.();
    navigate(item ? { kind: "board", item } : { kind: "board" });
  };
  return (
    <If when={model()}>
      {(shown) => (
        <View
          class="border-b border-border pb-1.5"
          style={{ marginHorizontal: -sizedValue(LIST_INSET) }}
          testID="sidebar-board-section"
        >
          <View style={{ paddingHorizontal: sizedValue(LIST_INSET) }}>
            <SectionHeader total={shown().total} />
            <Each of={shown().rows} key={(item) => item.entry.item.ref}>
              {(item) => <SectionRow item={item()} onOpen={() => open(item().entry.item.ref)} />}
            </Each>
            <If when={sidebarSummary(shown())}>
              {(text) => <SummaryRow text={text()} onOpen={() => open()} />}
            </If>
          </View>
        </View>
      )}
    </If>
  );
}

/** "GitHub" and what needs you; its context menu hides the section. */
function SectionHeader(props: { total: number }) {
  const count = () => needsYouText(props.total);
  return (
    <ContextMenu
      testID="sidebar-board-section-context"
      items={<MenuItem label="Hide from sidebar" testID="sidebar-board-hide" onSelect={() => updateBoardPrefs({ sidebarSection: false })} />}
    >
      <View
        class={cx("flex-row items-center gap-2 pb-1", sizingClass("pt", { touch: 10, pointer: 8 }), sizingClass("px", { touch: 12, pointer: 10 }))}
        accessibilityLabel={`GitHub, ${count()}`}
        testID="sidebar-board-section-header"
      >
        <View class={cx("shrink-0 items-center justify-center", sizingClass("size", HEADER_GLYPH))}>
          <Icon name="square-kanban" size={sizedValue(HEADER_GLYPH)} color="foreground-muted" />
        </View>
        <UiText size="sm" weight="medium" color="foreground-secondary" numberOfLines={1} class="min-w-0 shrink" leading="sm">
          GitHub
        </UiText>
        <View class="flex-1" />
        <UiText size="sm" color="foreground-muted" numberOfLines={1} class="shrink-0" style={TABULAR} accessibilityLabel={count()} testID="sidebar-board-section-count">
          {count()}
        </UiText>
      </View>
    </ContextMenu>
  );
}

/** A row's frame: the sidebar's row radius and hover, 28 pt tall on a pointer and 44 on touch. Each row adds its `items-*`. */
const ROW_CLASS = cx(
  "flex-row pr-2 hover:bg-surface-sidebar-hover active:bg-surface2",
  sizingClass("py", { touch: 8, pointer: 5 }),
  sizingClass("min-h", { touch: 44, pointer: 28 }),
  sizingRadius({ touch: "container", pointer: "control" }),
  ROW_PAD_CLASS,
  ROW_GAP_CLASS,
  PRESSABLE_FOCUS_RING.inside,
);

/** The glyph's slot: the session badge's width, as tall as the first line so the glyph sits on its middle. */
function LeadingSlot(props: { children: JSX.Element }) {
  return (
    <View class={cx("items-center justify-center", LEADING_WIDTH_CLASS)} style={{ height: stepLineHeight("base") }}>
      {props.children}
    </View>
  );
}

/** One Needs you item: "#702 title" on a line, then its reason, repository and age. Opens the item. */
function SectionRow(props: { item: MineItem; onOpen: () => void }) {
  const item = () => props.item.entry.item;
  const glyph = () => kindGlyph(item());
  const reason = () => sidebarReason(props.item);
  const age = () => describeCompactTimeAgo(item().updated, nowMinute()).label;
  const selected = () => {
    const current = route();
    return current.kind === "board" && current.item?.toLowerCase() === item().ref.toLowerCase();
  };
  return (
    <View
      role="button"
      focusable
      accessibilityLabel={`#${item().number} ${item().title}, ${reason().text}, ${repoName(item().repo)}, ${age()}`}
      accessibilityState={{ selected: selected() }}
      testID={`sidebar-board-row-${item().ref}`}
      class={cx(ROW_CLASS, "items-start", selected() && "bg-surface-sidebar-selected")}
      onPress={() => props.onOpen()}
    >
      <LeadingSlot>
        <Icon name={glyph().name} size={14} color={glyph().color} />
      </LeadingSlot>
      <View class="min-w-0 flex-1">
        <UiText size="base" weight="book" numberOfLines={1}>
          <UiText size="base" weight="book" color="foreground-muted">
            {`#${item().number} `}
          </UiText>
          {item().title}
        </UiText>
        <View class="flex-row items-center">
          <UiText
            size="sm"
            weight="book"
            color={reason().danger ? "status-danger-text" : "foreground-muted"}
            numberOfLines={1}
            class="min-w-0 shrink"
          >
            {reason().text}
          </UiText>
          <UiText size="sm" weight="book" color="foreground-muted" numberOfLines={1} class="shrink-0" style={TABULAR}>
            {` · ${repoName(item().repo)} · ${age()}`}
          </UiText>
        </View>
      </View>
    </View>
  );
}

/** "1 more needs you · 4 waiting · 5 shipped today": opens My work. It wraps rather than cut a part off in a narrow sidebar. */
function SummaryRow(props: { text: string; onOpen: () => void }) {
  return (
    <View
      role="button"
      focusable
      accessibilityLabel={props.text}
      testID="sidebar-board-summary"
      class={cx(ROW_CLASS, "items-center")}
      onPress={() => props.onOpen()}
    >
      <View class={cx("items-center justify-center", LEADING_WIDTH_CLASS)}>
        <Icon name="chevron-right" size={14} color="foreground-muted" />
      </View>
      <UiText size="sm" weight="book" color="foreground-muted" numberOfLines={2} class="min-w-0 flex-1">
        {props.text}
      </UiText>
    </View>
  );
}
