// History's list (desktop layout): date sections, rows with the selection box, folder › session title,
// badges and the project / host / branch / time columns, and the row's delete button and menu.
import { cleanup, keymap, List, signal, View, type Signal } from "nsh";
import { actionMenuTitle, createFocusRegion, DEFAULT_ACTIONS, FocusRegionView, isCompact, isNative, type FocusRegion } from "../../../app";
import { describeTimeAgo, nowMinute, type Core, type SessionNode } from "../../../core";
import {
  Alert,
  Button,
  controlSizingForLayout,
  Icon,
  IconButton,
  Menu,
  MenuItem,
  resolveIconButtonGapHitSlop,
  sizingClass,
  Spinner,
  StatusBadge,
  TOOLTIP_DELAY,
  UiText,
  cx,
  type ControlSizing,
} from "../../../ui";
import { historySessionKey, rowSelectionHandlers, type HistorySelection } from "../logic/selection";
import { HISTORY_ROW, HISTORY_TITLE_LINE_MIN_WIDTH, historyRowLayout, type HistoryRowLayout } from "../logic/row-layout";
import type { HistoryModel } from "../model";
import { dismissDeleteError, historyRowActions, rowDeleteError, type HistoryRowActions, type HistoryRowScope } from "../row-actions";
import { HighlightedText } from "./parts";
import { type Edges } from "nsh";
import { slopAtLeast } from "../../../ui/controls/hit-slop";
import { controlSizing } from "../../../ui/mobile/sizing";

type DateSectionKey = "today" | "yesterday" | "thisWeek" | "thisMonth" | "older";
const DATE_SECTION_ORDER: readonly DateSectionKey[] = ["today", "yesterday", "thisWeek", "thisMonth", "older"];
const DATE_SECTION_LABELS: Record<DateSectionKey, string> = {
  today: "Today",
  yesterday: "Yesterday",
  thisWeek: "This week",
  thisMonth: "This month",
  older: "Older",
};

export function deriveDateSectionKey(lastActivityAt: Date, now = new Date()): DateSectionKey {
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const yesterdayStart = new Date(todayStart.getTime() - 24 * 60 * 60 * 1000);
  const activityStart = new Date(lastActivityAt.getFullYear(), lastActivityAt.getMonth(), lastActivityAt.getDate());
  if (activityStart.getTime() >= todayStart.getTime()) return "today";
  if (activityStart.getTime() >= yesterdayStart.getTime()) return "yesterday";
  const diffDays = Math.floor((todayStart.getTime() - activityStart.getTime()) / (1000 * 60 * 60 * 24));
  if (diffDays <= 7) return "thisWeek";
  if (diffDays <= 30) return "thisMonth";
  return "older";
}

type ListItem = { type: "header"; key: string; section: DateSectionKey } | { type: "agent"; key: string; agent: SessionNode };

let cachedAgents: readonly SessionNode[] | undefined;
let cachedDay = "";
let cachedItems: ListItem[] = [];

export function historyListItems(agents: readonly SessionNode[]): ListItem[] {
  const now = new Date();
  const day = now.toDateString();
  if (agents === cachedAgents && day === cachedDay) return cachedItems;
  const buckets = new Map<DateSectionKey, SessionNode[]>();
  for (const agent of agents) {
    const section = deriveDateSectionKey(new Date(agent.session.time.updated), now);
    const bucket = buckets.get(section);
    if (bucket) bucket.push(agent);
    else buckets.set(section, [agent]);
  }
  const result: ListItem[] = [];
  for (const section of DATE_SECTION_ORDER) {
    const data = buckets.get(section);
    if (!data?.length) continue;
    result.push({ type: "header", key: `header:${section}`, section });
    for (const agent of data) result.push({ type: "agent", key: `${agent.serverId}:${agent.session.id}`, agent });
  }
  cachedAgents = agents;
  cachedDay = day;
  cachedItems = result;
  return result;
}

export function AgentList(props: {
  core: Core;
  model: HistoryModel;
  agents: readonly SessionNode[];
  search?: string;
  selection: HistorySelection;
  /** The screen's row scope: its delete walks and its open row menu. */
  scope: HistoryRowScope;
  /** A row or its checkbox was pressed: the screen focuses the list's scope. */
  onRowPress?: () => void;
}) {
  const items = () => historyListItems(props.agents);
  // Rows lay out by the width of a row's main area, between its selection box and its actions;
  // a row reports it as it lays out. Until then the rows are stacked.
  const mainWidth = signal(0);
  const layout = (): HistoryRowLayout => historyRowLayout(mainWidth(), isCompact());
  return (
    // The list clips to its own frame: it keeps the reader's place as the bar above it comes and goes.
    <View class="min-h-0 flex-1 overflow-hidden">
    <List
      each={items()}
      keyExtractor={(item) => item.key}
      estimatedItemSize={56}
      keyboardShouldPersistTaps="handled"
      style={{ flex: 1, minHeight: 0 }}
      // Content padding: paddingHorizontal xs 12, md 24 (a List's content class keeps the
      // breakpoint it mounted at, so the width is chosen here).
      contentClass={cx("pt-4 pb-6 gap-1", isCompact() ? "px-3" : "px-6")}
      testID="sessions-content"
    >
      {(item) => (
        <If
          when={item().type === "agent"}
          else={
            <View class="mb-2 mt-2 flex-row items-center gap-3 px-3">
              <UiText size="base" weight="medium" color="foreground-muted">
                {item().type === "header" ? DATE_SECTION_LABELS[(item() as Extract<ListItem, { type: "header" }>).section] : ""}
              </UiText>
            </View>
          }
        >
          <SessionRow
            core={props.core}
            model={props.model}
            node={() => (item() as Extract<ListItem, { type: "agent" }>).agent}
            search={props.search}
            selection={props.selection}
            scope={props.scope}
            onPress={props.onRowPress}
            layout={layout}
            onMeasure={(width) => mainWidth.set(width)}
          />
        </If>
      )}
    </List>
    </View>
  );
}

function SessionRow(props: {
  core: Core;
  model: HistoryModel;
  node: () => SessionNode;
  search?: string;
  selection: HistorySelection;
  scope: HistoryRowScope;
  onPress?: (controls?: readonly FocusRegion[]) => void;
  layout: () => HistoryRowLayout;
  /** The row's main area width, inside its padding. */
  onMeasure: (width: number) => void;
}) {
  const node = () => props.node();
  // The delete-error alert as a keep control: Retry hands the focus to the
  // list only while focus is inside the alert (e.g. on Dismiss); focus elsewhere stays.
  const alertRegion = createFocusRegion();
  const id = () => node().session.id;
  const key = () => historySessionKey(node());
  const actions = () => historyRowActions(props.core, node(), props.scope);
  const metadata = () => props.model.metadata(node());
  const projectName = () => metadata().folder;
  const branch = () => props.model.branchOf(node(), true);
  const folderDisplayName = () => {
    const directory = node().session.location.directory.replace(/[\\/]+$/, "");
    return directory.split(/[\\/]/).pop() || directory;
  };
  const sessionName = () => node().session.title ?? "New session";
  const host = () => props.core.host(node().serverId);
  const hostLabel = () => host()?.name() ?? node().serverId;
  const pendingCount = () => (host()?.sessionPermissions(id()).length ?? 0) + (host()?.sessionForms(id()).length ?? 0);
  const selected = () => props.selection.isSelected(key());
  const selecting = () => props.selection.active();
  const handlers = () => rowSelectionHandlers(props.selection, key(), () => actions().open());
  const timeAgo = () => describeTimeAgo(new Date(node().session.time.updated), nowMinute()).label;
  const query = () => props.search ?? "";
  const layout = () => props.layout();
  // The session icon and title: on the wide row's title line it takes what the folder name leaves
  // (agentTitleWide), stacked it has a line of its own.
  const agentTitle = () => (
    <View
      class="min-w-0 shrink flex-row items-center gap-2"
      style={layout().stacked ? undefined : { flexGrow: 1, flexBasis: 0, minWidth: HISTORY_TITLE_LINE_MIN_WIDTH }}
    >
      <View class="shrink-0">
        <Icon name="bot" size={HISTORY_ROW.sessionIconSize} color="foreground-muted" />
      </View>
      <HighlightedText
        query={query()}
        text={sessionName() || "New session"}
        color="foreground-muted"
        class="min-w-0 shrink"
        testID={`agent-row-title-${node().serverId}-${id()}`}
      />
    </View>
  );
  return (
    <View class="group">
      <View class="flex-row items-center">
        {/* selection.ts rowSelectionState: in the compact layout the box (and its slot) only while selecting. */}
        <If when={!isCompact() || selecting()}>
          <RowCheckbox
            selected={selected()}
            selecting={selecting()}
            label={`Select ${sessionName()}`}
            onPress={(event) => {
              props.onPress?.();
              handlers().onCheckboxPress(event);
            }}
            testID={`history-checkbox-${id()}`}
          />
        </If>
        <View
          role="button"
          accessibilityState={{ selected: selected(), disabled: actions().pending() }}
          accessibilityLabel={`${folderDisplayName() || projectName()} ${sessionName()}`}
          disabled={actions().pending()}
          testID={`session-${id()}`}
          // Row: below md it rounds (lg) and keeps 4 pt under it.
          class={cx(
            "min-w-0 flex-1 flex-row items-center px-3 py-2 max-md:rounded-(--radius-control) max-md:mb-1 hover:bg-surface1 active:bg-surface2",
            selected() && "bg-surface2 hover:bg-surface2"
          )}
          onPress={(event) => {
            props.onPress?.();
            handlers().onPress(event);
          }}
          onLongPress={() => handlers().onLongPress?.()}
          // a 400 ms hold starts the selection (how touch selects: the box shows on hover).
          delayLongPress={400}
          // px-3 on each side: the main area is what the content and the columns share.
          onLayout={(event) => props.onMeasure(event.bounds.size.width - 24)}
        >
          <View class="min-w-0 flex-1 overflow-hidden">
            <View class="flex-row flex-nowrap items-center gap-2 overflow-hidden">
              <HighlightedText
                query={query()}
                text={folderDisplayName() || projectName()}
                class={layout().stacked ? "max-w-full shrink" : "shrink"}
                style={layout().stacked ? undefined : { minWidth: HISTORY_ROW.folderMinWidth, maxWidth: HISTORY_ROW.folderMaxWidth }}
                testID={`agent-row-workspace-${node().serverId}-${id()}`}
              />
              <If when={!layout().stacked}>
                <Icon name="chevron-right" size={HISTORY_ROW.chevronSize} color="foreground-muted" />
                {agentTitle()}
              </If>
              <If when={pendingCount() > 0}>
                <StatusBadge label={`${pendingCount()} pending`} variant="warning" />
              </If>
            </View>
            <If when={layout().stacked}>{agentTitle()}</If>
            {/* The stacked row's facts: project · branch · time · host, wrapping (rowMetaRow). */}
            <If when={layout().stacked}>
              <View class="mt-[2px] flex-row flex-wrap items-center gap-1" testID={`history-row-meta-${id()}`}>
                <HighlightedText
                  query={query()}
                  text={projectName()}
                  color="foreground-muted"
                  class="max-w-full"
                  testID={`agent-row-project-${node().serverId}-${id()}`}
                />
                <MetaSeparator />
                <HighlightedText
                  query={query()}
                  text={branch()}
                  color="foreground-muted"
                  class="max-w-full"
                  testID={`agent-row-branch-${node().serverId}-${id()}`}
                />
                <MetaSeparator />
                <UiText size="base" color="foreground-muted" numberOfLines={1} class="max-w-full">
                  {timeAgo()}
                </UiText>
                <MetaSeparator />
                <UiText size="base" color="foreground-muted" numberOfLines={1} class="max-w-full">
                  {hostLabel()}
                </UiText>
              </View>
            </If>
          </View>
          <If when={!layout().stacked}>
            <View class="shrink-0 flex-row items-center" style={{ gap: HISTORY_ROW.columnGap }}>
              <HighlightedText
                query={query()}
                text={projectName()}
                color="foreground-muted"
                class="shrink-0"
                style={{ width: HISTORY_ROW.metaColumnWidth }}
                testID={`agent-row-project-${node().serverId}-${id()}`}
              />
              <If when={layout().host}>
                <UiText
                  size="base"
                  color="foreground-muted"
                  numberOfLines={1}
                  class="shrink-0 text-right"
                  style={{ width: HISTORY_ROW.hostColumnWidth, marginLeft: HISTORY_ROW.hostColumnMargin }}
                  testID={`agent-row-host-${node().serverId}-${id()}`}
                >
                  {hostLabel()}
                </UiText>
              </If>
              <HighlightedText
                query={query()}
                text={branch()}
                color="foreground-muted"
                class="shrink-0"
                style={{ width: HISTORY_ROW.metaColumnWidth }}
                testID={`agent-row-branch-${node().serverId}-${id()}`}
              />
              <UiText
                size="base"
                color="foreground-muted"
                numberOfLines={1}
                class="shrink-0 text-right"
                style={{ width: HISTORY_ROW.timeColumnWidth }}
              >
                {timeAgo()}
              </UiText>
            </View>
          </If>
        </View>
        {/* A compact row gives its actions' room to the selection while one is under way. */}
        <If when={!(isCompact() && selecting())}>
          <RowActions node={node} actions={actions()} openMenu={props.scope.openMenu} rowKey={key()} onKeepFocus={props.onPress} alertRegion={alertRegion} />
        </If>
      </View>
      <If when={rowDeleteError(node())}>
        {(message) => (
          <FocusRegionView region={alertRegion} stop={false}>
          <Alert title="Could not delete session" description={message()} variant="error" size="sm">
            <Button
              size="xs"
              variant="outline"
              onPress={() => {
                props.onPress?.([alertRegion]);
                void actions().remove();
              }}
            >
              Retry
            </Button>
            <Button size="xs" variant="ghost" onPress={() => dismissDeleteError(node())}>
              Dismiss
            </Button>
          </Alert>
          </FocusRegionView>
        )}
      </If>
    </View>
  );
}

/** The stacked row's "·" between facts (sessionMetaSeparator: base, foreground-muted, 70 %). */
function MetaSeparator() {
  return (
    <UiText size="base" color="foreground-muted" class="opacity-70">
      ·
    </UiText>
  );
}

/**
 * The selection box's press slop: vertically it reaches 44 on touch (12 a side) and 32 on the pointer (6). Sideways it
 * stops at its 28 pt slot (4 a side) on both: wider slop would take the row's title, which is the row's own press.
 */
export function rowCheckboxHitSlop(sizing: ControlSizing = controlSizing()): Partial<Edges> {
  const vertical = slopAtLeast(20, 6, sizing);
  return { top: vertical, bottom: vertical, left: 4, right: 4 };
}

/**
 * A row's selection box: a 28 pt slot holding a 20 pt box, radius 4,
 * 1 pt `foreground-muted` border; selected it fills `accent` with a 14 pt check. It keeps its space
 * hidden and shows while a selection is under way or the pointer is on the row.
 */
function RowCheckbox(props: {
  selected: boolean;
  selecting: boolean;
  label: string;
  onPress: (event: { modifiers?: { shift?: boolean; platform?: boolean; control?: boolean } }) => void;
  testID: string;
}) {
  // Space presses the focused box (a view that takes presses); Shift+Space passes Shift on, so it ranges as
  // Shift+click does. Bound while the box has the focus, it comes before the press.
  let unbindShiftSpace: (() => void) | undefined;
  const releaseShiftSpace = () => {
    unbindShiftSpace?.();
    unbindShiftSpace = undefined;
  };
  cleanup(releaseShiftSpace);
  return (
    <View class={cx("w-7 shrink-0 items-center justify-center", !props.selecting && "opacity-0 group-hover:opacity-100")}>
      <View
        role="checkbox"
        accessibilityState={{ checked: props.selected }}
        accessibilityLabel={props.label}
        hitSlop={rowCheckboxHitSlop()}
        testID={props.testID}
        class={cx(
          "size-5 items-center justify-center rounded-(--radius-legacy-2) border",
          props.selected ? "border-accent bg-accent" : "border-foreground/30"
        )}
        onPress={(event) => props.onPress(event)}
        onFocus={() => {
          releaseShiftSpace();
          unbindShiftSpace = keymap.bind("shift+space", () => props.onPress({ modifiers: { shift: true } }), { forFocus: true });
        }}
        onBlur={releaseShiftSpace}
      >
        <If when={props.selected}>
          <Icon name="check" size={14} color="accent-foreground" />
        </If>
      </View>
    </View>
  );
}

/** Delete and Session actions sit 8 pt apart on a pointer (4 on touch): 4 pt a side on the Mac reaches 28 wide, none on touch. */
export function rowActionHitSlop(sizing: ControlSizing) {
  return resolveIconButtonGapHitSlop(8, sizing);
}

/** The delete button and the session menu, shown on hover, while the menu is open or a delete runs. */
function RowActions(props: {
  node: () => SessionNode;
  actions: HistoryRowActions;
  /** The screen's open row menu (HistoryRowScope.openMenu): this row's stays shown while its menu is open. */
  openMenu: Signal<string | null>;
  rowKey: string;
  /** Delete is disabled while pending: History takes its focus first (`useHistoryDelete` `keepFocus`). */
  onKeepFocus?: (controls?: readonly FocusRegion[]) => void;
  /** The delete-error alert as a keep control, beside this row's Delete button. */
  alertRegion: FocusRegion;
}) {
  const deleteRegion = createFocusRegion();
  const id = () => props.node().session.id;
  const openMenu = props.openMenu;
  // No `compact` on these IconButtons: their sizing is the device's (controlSizingForLayout(false)).
  const actionHitSlop = () => rowActionHitSlop(controlSizingForLayout(false));
  const pinned = () => openMenu() === props.rowKey || props.actions.deleting();
  return (
    <View class="shrink-0 justify-center">
      {/* No hover on touch: the actions always show (`hovered || isNative || compact`). */}
      <View class={cx("flex-row items-center", sizingClass("gap", { touch: 4, pointer: 8 }), !pinned() && !isNative && !isCompact() && "opacity-0 group-hover:opacity-100")}>
        <If
          when={props.actions.deleting()}
          else={
            // ToolbarButton with a static foregroundMuted DensityIcon: only the frame highlights on hover.
            <FocusRegionView region={deleteRegion} stop={false} class="shrink-0">
              <IconButton
                icon="trash"
                size="small"
                accessibilityLabel="Delete session"
                tooltip="Delete session"
                tooltipDelay={TOOLTIP_DELAY.toolbar}
                color="foreground-muted"
                hoverColor="foreground-muted"
                hitSlop={actionHitSlop()}
                testID={`history-delete-${id()}`}
                onPress={() => {
                  props.onKeepFocus?.([deleteRegion, props.alertRegion]);
                  void props.actions.remove();
                }}
              />
            </FocusRegionView>
          }
        >
          <IconButton icon="trash" size="small" accessibilityLabel="Delete session" disabled hitSlop={actionHitSlop()} testID={`history-delete-${id()}`}>
            <Spinner size={14} color="foreground-muted" />
          </IconButton>
        </If>
        <Menu
          align="end"
          minWidth={260}
          sheetTitle="Session actions"
          testID={`history-session-menu-${id()}`}
          compactMode="sheet"
          onOpenChange={(open) => openMenu.set(open ? props.rowKey : openMenu() === props.rowKey ? null : openMenu())}
          trigger={
            // ToolbarButton kind="menu": its tooltip (300 ms, shut while the menu is open) and a static glyph.
            <IconButton
              icon="dots-vertical"
              size="small"
              accessibilityLabel="Session actions"
              tooltip="Session actions"
              tooltipDelay={TOOLTIP_DELAY.toolbar}
              expanded={openMenu() === props.rowKey}
              hasPopup
              color="foreground-muted"
              hoverColor="foreground-muted"
              hitSlop={actionHitSlop()}
              testID={`history-menu-${id()}`}
            />
          }
        >
          <HistorySessionMenuItems node={props.node} actions={props.actions} />
        </Menu>
      </View>
    </View>
  );
}

/** The row menu (SessionMenuItems without rename, as History rows have none): every History row is archived, so copy and Restore. */
/** A row menu label from the action catalog (actionMenuTitle), its pending title while it runs. */
function menuLabel(actionId: string, pending: boolean): string {
  return (pending ? DEFAULT_ACTIONS[actionId]?.pendingTitle : undefined) ?? actionMenuTitle(actionId);
}

function HistorySessionMenuItems(props: { node: () => SessionNode; actions: HistoryRowActions }) {
  const a = props.actions;
  const id = () => props.node().session.id;
  return (
    <>
      <MenuItem
        label="Copy session ID"
        leading={<Icon name="copy" size={14} color="foreground-muted" />}
        testID={`sidebar-workspace-menu-copy-id-${id()}`}
        onSelect={a.copyId}
      />
      <MenuItem
        label={menuLabel("session.restore", a.restoring())}
        leading={<Icon name="archive-restore" size={14} color="foreground-muted" />}
        pending={a.restoring()}
        testID={`history-menu-restore-${id()}`}
        onSelect={a.restore}
      />
    </>
  );
}
