// The Project view as a Table (PLAN-v2 §1.7): NSH's DataTable over one flat list of Status groups and rows made from the same
// `board.project` answer. An issue's pull requests are indented rows under it. A group folds (Done and all-closed groups start folded); Show N
// more asks for the rest of a group through `expand`, as a column does. The columns keep their widths and the table scrolls sideways.
// An issue's row, a pull request's (nested or a card of its own) and any other item's open the item menu on a right click.
import { computed, signal, View, type JSX, type ViewRef } from "nsh";
import { AvatarGroup, DataTable, type DataTableCell, type DataTableColumn, type DataTableContextMenu, type DataTableRef } from "nsh/base";
import type { BoardItem, BoardProjectItem, BoardProjectResponse } from "@hoorse/protocol/board";
import { checksLabel } from "@hoorse/protocol/work";
import { describeCompactTimeAgo, folderName, nowMinute, projectIdentityKey, useCore } from "../../../core";
import {
  controlSizing,
  cx,
  Icon,
  lineHeightOf,
  ProjectIcon,
  StatusBadge,
  StatusDot,
  StatusRing,
  UiText,
  workFontSizes,
} from "../../../ui";
import { refNumber } from "../../work/link-row";
import { TABULAR, workLineSize, WorkText } from "../../work/text";
import { ItemActionsMenu } from "../actions/menu";
import { BoardAvatar, isBot, isViewer } from "../avatar";
import { kindGlyph } from "../figures";
import { sessionsByRef, type BoardSession } from "../sessions";
import { columnSlug, statusColor, type ProjectWho } from "./model";
import {
  childPull,
  diffCell,
  foldKey,
  pullBoardItem,
  reviewCell,
  rowPeople,
  rowPull,
  tableRowHeight,
  tableRowClass,
  tableRows,
  TABLE_COLUMN_IDS,
  TABLE_COLUMN_TITLES,
  TABLE_COLUMN_WIDTH,
  type TableColumnId,
  type TablePull,
  type TableRow,
} from "./table-model";

type ItemRow = Extract<TableRow, { type: "item" }>;
/** A row with cells past Title: an issue's, any other item's, a pull request's. */
type WorkRow = Extract<TableRow, { type: "item" | "pull" }>;

const itemRow = (row: TableRow | undefined): ItemRow | undefined => (row?.type === "item" ? row : undefined);
const pullRow = (row: TableRow | undefined) => (row?.type === "pull" ? row : undefined);
const workRow = (row: TableRow | undefined): WorkRow | undefined => (row?.type === "item" || row?.type === "pull" ? row : undefined);
const pullOf = (row: WorkRow): TablePull | null => (row.type === "item" ? rowPull(row.entry) : childPull(row.pull));

const AVATAR_SIZE = 18;
const MAX_PEOPLE = 3;

function boardItem(entry: BoardProjectItem): BoardItem | null {
  return entry.item.kind === "draft" ? null : entry.item;
}

/** The text sizes of a row: the Work card's line rule (PLAN-v2 §1.14), by touch as the Work card decides it. */
function lines() {
  const touch = () => controlSizing() === "touch";
  return {
    touch,
    primary: () => workLineSize("primary", touch()),
    secondary: () => workLineSize("secondary", touch()),
    height: () => tableRowHeight(lineHeightOf(workFontSizes()[workLineSize("primary", touch())], "ui"), touch()),
  };
}

function Dash(props: { size: ReturnType<typeof workLineSize> }): JSX.Element {
  return (
    <WorkText size={props.size} color="foreground-muted">
      —
    </WorkText>
  );
}

/** A cell's box: the whole cell, 12 pt before its content. */
const CELL = "h-full min-w-0 flex-row items-center gap-1.5 overflow-hidden pl-3";

/** A row's fill under the pointer, and while its menu is open: the Work card's link rows' (`hover:bg-interaction-highlight`, `open`). */
const ROW_HOVER = "bg-interaction-highlight";

/** The row the keys are on: the next step, over a group's own fill and your rows' tint too (a row's own classes come last). */
const ROW_SELECTED = "!bg-surface2";

/** An issue's pull request's row is indented this far: its glyph lines up with the issue's title. */
const PULL_INDENT = 24;

function DiffText(props: { counts: { added: string; removed: string }; size: ReturnType<typeof workLineSize>; testID?: string }): JSX.Element {
  return (
    <WorkText size={props.size} color="foreground-muted" style={TABULAR} numberOfLines={1} testID={props.testID}>
      <WorkText size={props.size} color="diff-addition" style={TABULAR}>
        {props.counts.added}
      </WorkText>
      {" "}
      <WorkText size={props.size} color="diff-deletion" style={TABULAR}>
        {props.counts.removed}
      </WorkText>
    </WorkText>
  );
}

/** The diff (`+1,351 −30`) whole, or a dash when it doesn't fit or isn't known; nothing at all with `dash` false. */
function PullCell(props: { pull: TablePull | null; dash: boolean; size: ReturnType<typeof workLineSize> }): JSX.Element {
  const diff = () => (props.pull ? diffCell(props.pull) : null);
  // An unseen copy of the diff measures it: a diff is never cut, and the item page has it whole.
  const diffWidth = signal<number | null>(null);
  const diffShown = () => {
    const width = diffWidth();
    return width !== null && width < TABLE_COLUMN_WIDTH.pull;
  };
  const dash = () => (props.dash ? <Dash size={props.size} /> : null);
  return (
    <If when={props.pull ? diff() : null} else={dash()}>
      {(counts) => (
        <>
          <View
            class="absolute top-0 left-0"
            style={{ opacity: 0, pointerEvents: "none" }}
            accessibilityElementsHidden
            onLayout={(event) => diffWidth.set(event.bounds.size.width)}
          >
            <DiffText counts={counts()} size={props.size} />
          </View>
          <If when={diffShown()} else={dash()}>
            <DiffText counts={counts()} size={props.size} testID={`table-diff-${props.pull!.ref}`} />
          </If>
        </>
      )}
    </If>
  );
}

function ChecksCell(props: { pull: TablePull | null; size: ReturnType<typeof workLineSize> }): JSX.Element {
  // A merged or closed pull request's checks are history: the cell stays empty, as the Review cell does.
  const checks = () => {
    const pull = props.pull;
    return pull && pull.state !== "merged" && pull.state !== "closed" ? pull.checks : undefined;
  };
  const label = () => checksLabel(checks());
  return (
    <If when={label()}>
      {(text) => (
        <View class="flex-row items-center gap-1.5" accessibilityLabel={`Checks ${text()}`}>
          <If
            when={checks()?.state === "pending"}
            else={<StatusDot color={checks()?.state === "fail" ? "status-dot-danger" : "status-dot-success"} size={6} />}
          >
            <StatusRing />
          </If>
          <WorkText size={props.size} color="foreground-muted" style={TABULAR} numberOfLines={1}>
            {text()}
          </WorkText>
        </View>
      )}
    </If>
  );
}

function PeopleCell(props: { entry: BoardProjectItem; login: string | null; size: ReturnType<typeof workLineSize> }): JSX.Element {
  // Other people only (U6's rule, as on the cards): the row's tint already says it is yours.
  const people = () => rowPeople(props.entry).filter((login) => !isViewer(login, props.login));
  return (
    <AvatarGroup
      limit={MAX_PEOPLE}
      total={people().length}
      class="flex-row items-center gap-1.5"
      overflow={
        <WorkText size={props.size} color="foreground-muted" style={TABULAR} numberOfLines={1}>
          {`+${people().length - MAX_PEOPLE}`}
        </WorkText>
      }
    >
      <Each of={people().slice(0, MAX_PEOPLE)} key={(login) => login}>
        {(login) => <BoardAvatar login={login()} size={AVATAR_SIZE} bot={isBot(login())} small testID={`table-avatar-${login()}`} />}
      </Each>
    </AvatarGroup>
  );
}

function SessionCell(props: { session: BoardSession | undefined; size: ReturnType<typeof workLineSize> }): JSX.Element {
  return (
    <If when={props.session} else={<Dash size={props.size} />}>
      {(session) => (
        <View class="min-w-0 flex-1 flex-row items-center gap-1.5" testID={`table-session-${session().sessionId}`}>
          <ProjectIcon
            initial={folderName(session().folder).trim().charAt(0).toUpperCase() || "/"}
            identityKey={projectIdentityKey(folderName(session().folder))}
            size={14}
          />
          <WorkText size={props.size} color="foreground-unselected" numberOfLines={1} class="min-w-0 flex-1">
            {session().title}
          </WorkText>
          <If when={session().running}>
            <StatusRing />
          </If>
        </View>
      )}
    </If>
  );
}

/** What a row says in each column, as text: the table's own copy. */
function rowText(row: TableRow): Record<string, string> {
  if (row.type === "group") return { title: `${row.name} ${row.count}` };
  if (row.type === "more") return { title: `Show ${row.hidden} more` };
  if (row.type === "pull") return { title: `${refNumber(row.pull.ref)} ${row.pull.title ?? ""}` };
  return { title: row.entry.item.title, status: row.status };
}

/** The row's own test id and accessible name, on its Title cell: the rows themselves are the table's. */
function titleIdentity(row: TableRow): { testID: string; label: string } {
  switch (row.type) {
    case "group": {
      const slug = columnSlug(row.name);
      return { testID: `table-group-${slug}`, label: `${row.name}, ${row.count}` };
    }
    case "more":
      return { testID: `table-more-${columnSlug(row.name)}`, label: `Show ${row.hidden} more in ${row.name}` };
    case "pull":
      return { testID: `table-pull-${row.pull.ref}`, label: `${refNumber(row.pull.ref)} ${row.pull.title ?? ""}`.trim() };
    case "item": {
      const item = boardItem(row.entry);
      return item
        ? { testID: `table-row-${item.ref}`, label: `#${item.number} ${row.entry.item.title}` }
        : { testID: `table-row-draft-${row.entry.id}`, label: row.entry.item.title };
    }
  }
}

/** What a row's item menu acts on: an item, or a pull request under its issue; none for a group, Show more or a draft (no page, nothing to start). */
function menuItem(row: TableRow | undefined): BoardItem | null {
  if (row?.type === "item") return boardItem(row.entry);
  if (row?.type === "pull") return pullBoardItem(row.pull, row.issueUrl);
  return null;
}

export function ProjectTable(props: {
  hostId: string;
  response: BoardProjectResponse;
  who: ProjectWho;
  onOpenItem: (ref: string) => void;
  onExpand: (expand: readonly string[]) => void;
}): JSX.Element {
  const core = useCore();
  const sessions = computed(() => sessionsByRef(core));
  const sizes = lines();
  // Folding the user chose, by group; kept in memory only.
  const folds = signal<ReadonlyMap<string, boolean>>(new Map());
  const rows = computed(() => tableRows(props.response, props.who, folds()));
  const data = computed(() => rows().map(rowText));
  const rowClasses = computed(() => rows().map((row) => tableRowClass(row, props.who)));
  // An item's menu (the item menu, as the cards have it): the table reports where it was asked for, in the root view, and the
  // menu's trigger is a point there in the table's own box.
  const menu = signal<{ item: BoardItem; x: number; y: number } | null>(null);
  let box: ViewRef | undefined;
  let grid: DataTableRef | undefined;
  const openMenu = ({ row, x, y }: DataTableContextMenu) => {
    const item = menuItem(row == null ? undefined : rows()[row]);
    if (item) void box?.measure().then((at) => at && menu.set({ item, x: x - at.pagePosition.x, y: y - at.pagePosition.y }));
  };
  const closeMenu = () => {
    menu.set(null);
    grid?.clearMenuTarget();
  };
  // The table selects the row a press lands on as well; only a row the keys moved to is marked. A press reports its
  // selection first, then itself.
  const byKeys = signal(false);
  const press = (index: number) => {
    const row = rows()[index];
    if (!row) return;
    if (row.type === "group") folds.set(new Map(folds()).set(foldKey(row.option), !row.folded));
    else if (row.type === "more") props.onExpand(row.expand);
    else if (row.type === "pull") props.onOpenItem(row.pull.ref);
    else {
      const item = boardItem(row.entry);
      if (item) props.onOpenItem(item.ref);
    }
  };
  // A cell past Title draws its content where `pick` finds something, and is one bare view elsewhere (every group's and
  // Show more's). The view has a height because NSH 0.11 lays a cell with no sized child out once more.
  const cell =
    <T,>(pick: (row: TableRow | undefined) => T | null | undefined, content: (value: () => T) => JSX.Element, end = false) =>
    (at: DataTableCell) => (
      <If when={pick(rows()[at.row])} else={<View class="h-full" />}>
        {(value) => <View class={cx(CELL, end && "justify-end pr-3")}>{content(value)}</View>}
      </If>
    );
  const session = (row: WorkRow) => {
    const ref = row.type === "item" ? boardItem(row.entry)?.ref : row.pull.ref;
    return ref ? sessions().get(ref.toLowerCase())?.[0] : undefined;
  };
  const review = (row: TableRow | undefined) => {
    const work = workRow(row);
    const pull = work && pullOf(work);
    return pull && reviewCell(pull);
  };
  const renderers: Record<TableColumnId, (at: DataTableCell) => JSX.Element> = {
    status: cell(itemRow, (row) => (
      <>
        <StatusDot color={statusColor(row().color)} size={7} />
        <WorkText
          size={sizes.primary()}
          color="foreground-secondary"
          numberOfLines={1}
          class="min-w-0 shrink"
          testID={`table-status-${boardItem(row().entry)?.ref ?? row().entry.id}`}
        >
          {row().status}
        </WorkText>
      </>
    )),
    assignee: cell(workRow, (row) => (
      <>
        <If when={itemRow(row())}>{(item) => <PeopleCell entry={item().entry} login={props.response.login} size={sizes.secondary()} />}</If>
        <If when={pullRow(row())?.pull.author}>
          {(login) => (isViewer(login(), props.response.login) ? null : <BoardAvatar login={login()} size={AVATAR_SIZE} bot={isBot(login())} small testID={`table-avatar-${login()}`} />)}
        </If>
      </>
    )),
    pull: cell(workRow, (row) => <PullCell pull={pullOf(row())} dash={(itemRow(row())?.pulls ?? 0) === 0} size={sizes.secondary()} />),
    checks: cell(workRow, (row) => <ChecksCell pull={pullOf(row())} size={sizes.secondary()} />),
    review: cell(review, (pill) => <StatusBadge variant={pill().variant} label={pill().label} class="self-center" />),
    session: cell(workRow, (row) => <SessionCell session={session(row())} size={sizes.secondary()} />),
    updated: cell(
      itemRow,
      (row) => (
        <WorkText size={sizes.secondary()} color="foreground-muted" style={TABULAR} numberOfLines={1}>
          {describeCompactTimeAgo(row().entry.item.updated, nowMinute()).label}
        </WorkText>
      ),
      true,
    ),
  };
  // The title column grows with the table; the others keep their widths (a cell's own width and the 12 pt before it, which
  // its padding takes; the last has 12 at its end too), and the table scrolls sideways when they do not fit.
  const columns: DataTableColumn[] = [
    { key: "title", title: "Title", width: 360, minWidth: 200, grow: 1, selectable: false, renderCell: (at) => <TitleCell row={rows()[at.row]} size={sizes} /> },
    ...TABLE_COLUMN_IDS.map(
      (id): DataTableColumn => ({
        key: id,
        title: TABLE_COLUMN_TITLES[id],
        width: TABLE_COLUMN_WIDTH[id] + (id === "updated" ? 24 : 12),
        align: id === "updated" ? "end" : "start",
        selectable: false,
        renderCell: renderers[id],
      }),
    ),
  ];
  return (
    <View class="min-h-0 flex-1" ref={(node) => (box = node)} testID="project-table">
      <DataTable
        columns={columns}
        data={data()}
        rowClasses={rowClasses()}
        rowHeight={sizes.height()}
        rowSelectable
        cellSelectable={false}
        columnSelectable={false}
        onSelectionChange={() => byKeys.set(true)}
        onRowPress={({ row }) => {
          byKeys.set(false);
          press(row);
        }}
        onRowActivate={({ row }) => press(row)}
        accessibilityLabel="Project table"
        classes={{ header: "text-foreground-muted", headerCell: "px-3", rowHover: ROW_HOVER, rowSelected: byKeys() ? ROW_SELECTED : "", rowActive: ROW_HOVER }}
        ref={(node) => (grid = node)}
        onContextMenu={openMenu}
        class="min-h-0 flex-1"
        testID="project-data-table"
      />
      <If when={menu()}>
        {(at) => (
          <ItemActionsMenu hostId={props.hostId} item={at().item} mode="context" open onClose={closeMenu}>
            <View class="absolute size-px" style={{ left: at().x, top: at().y }} />
          </ItemActionsMenu>
        )}
      </If>
    </View>
  );
}

/** The Title cell: a group's header, Show more, an item or a pull request, with the row's test id and accessible name. */
function TitleCell(props: { row: TableRow | undefined; size: ReturnType<typeof lines> }): JSX.Element {
  const s = props.size;
  const identity = () => (props.row ? titleIdentity(props.row) : undefined);
  const group = () => (props.row?.type === "group" ? props.row : undefined);
  const more = () => (props.row?.type === "more" ? props.row : undefined);
  const closed = (row: ItemRow) => {
    const value = boardItem(row.entry);
    return value !== null && (value.state === "closed" || value.state === "merged");
  };
  return (
    <View class={CELL} testID={identity()?.testID} accessibilityLabel={identity()?.label}>
      <If when={group()}>
        {(g) => (
          <>
            <Icon name={g().folded ? "chevron-right" : "chevron-down"} size={14} color="foreground-muted" />
            <StatusDot color={statusColor(g().color)} size={8} />
            <UiText size="picker" weight="medium" color="foreground-secondary" numberOfLines={1} class="min-w-0 shrink" testID={`table-group-name-${columnSlug(g().name)}`}>
              {g().name}
            </UiText>
            <UiText size="sm" color="foreground-muted" style={TABULAR} numberOfLines={1} testID={`table-count-${columnSlug(g().name)}`}>
              {String(g().count)}
            </UiText>
          </>
        )}
      </If>
      <If when={more()}>
        {(m) => (
          <View style={{ paddingLeft: PULL_INDENT }}>
            <UiText control size="xs" color="foreground-muted" numberOfLines={1}>
              {`Show ${m().hidden} more`}
            </UiText>
          </View>
        )}
      </If>
      <If when={itemRow(props.row)}>
        {(i) => {
          const glyph = () => {
            const value = boardItem(i().entry);
            return value ? kindGlyph(value) : { name: "circle" as const, color: "foreground-muted" as const };
          };
          return (
            <>
              <Icon name={glyph().name} size={16} color={glyph().color} />
              <WorkText size={s.primary()} color={closed(i()) ? "foreground-secondary" : "foreground"} numberOfLines={1} class="min-w-0 flex-1">
                <WorkText size={s.primary()} color="foreground-muted" style={TABULAR}>
                  {boardItem(i().entry) ? `#${boardItem(i().entry)!.number} ` : ""}
                </WorkText>
                {i().entry.item.title}
              </WorkText>
            </>
          );
        }}
      </If>
      <If when={pullRow(props.row)}>
        {(p) => {
          const glyph = () => kindGlyph({ kind: "pr", state: p().pull.state });
          const open = () => p().pull.state === "open" || p().pull.state === "draft";
          return (
            <View class="min-w-0 flex-1 flex-row items-center gap-2" style={{ paddingLeft: PULL_INDENT }}>
              <Icon name={glyph().name} size={14} color={glyph().color} />
              <WorkText size={s.secondary()} color={open() ? "foreground" : "foreground-secondary"} numberOfLines={1} class="min-w-0 flex-1">
                <WorkText size={s.secondary()} color="foreground-muted" style={TABULAR}>
                  {p().pull.title ? `${refNumber(p().pull.ref)} ` : refNumber(p().pull.ref)}
                </WorkText>
                {p().pull.title ?? ""}
              </WorkText>
            </View>
          );
        }}
      </If>
    </View>
  );
}
