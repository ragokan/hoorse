// The Project view as a Table (PLAN-v2 §1.7): one virtualized list of Status groups and rows over the same
// `board.project` answer, under a pinned column header. A group folds (Done and all-closed groups start folded); Show N
// more asks for the rest of a group through `expand`, as a column does. Columns drop with the measured width.
import { computed, List, signal, View, type JSX } from "nsh";
import type { BoardItem, BoardProjectItem, BoardProjectResponse } from "@hoorse/protocol/board";
import { checksLabel } from "@hoorse/protocol/work";
import { describeCompactTimeAgo, folderName, nowMinute, projectIdentityKey, useCore } from "../../../core";
import {
  controlSizing,
  cx,
  Icon,
  lineHeightOf,
  Pressable,
  ProjectIcon,
  StatusBadge,
  StatusDot,
  StatusRing,
  UiText,
  verticalHitSlop,
  workFontSizes,
} from "../../../ui";
import { workLineSize, WorkText } from "../../work/text";
import { ItemActionsMenu } from "../actions/menu";
import { BoardAvatar, isViewer } from "../avatar";
import { kindGlyph } from "../mine/row";
import { sessionsByRef, type BoardSession } from "../sessions";
import { columnSlug, statusColor } from "./model";
import { TABULAR } from "./tab";
import {
  diffCell,
  foldKey,
  pullsByRef,
  reviewCell,
  rowPeople,
  rowPull,
  tableColumns,
  tableRowHeight,
  tableRows,
  TABLE_COLUMN_TITLES,
  TABLE_COLUMN_WIDTH,
  TABLE_ROW_PAD,
  type TableColumnId,
  type TablePull,
  type TableRow,
} from "./table-model";

type ItemRow = Extract<TableRow, { type: "item" }>;
type GroupRow = Extract<TableRow, { type: "group" }>;
type MoreRow = Extract<TableRow, { type: "more" }>;

const AVATAR_SIZE = 18;
const MAX_PEOPLE = 3;

function isBot(login: string): boolean {
  return login.endsWith("[bot]") || login.endsWith("-bot");
}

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

function Cell(props: { id: TableColumnId; children: JSX.Element; testID?: string }): JSX.Element {
  return (
    <View
      class={cx("shrink-0 flex-row items-center gap-1.5 overflow-hidden", props.id === "updated" && "justify-end")}
      style={{ width: TABLE_COLUMN_WIDTH[props.id] }}
      testID={props.testID}
    >
      {props.children}
    </View>
  );
}

function Dash(props: { size: ReturnType<typeof workLineSize> }): JSX.Element {
  return (
    <WorkText size={props.size} color="foreground-muted">
      —
    </WorkText>
  );
}

function PullGlyph(props: { state: BoardItem["state"] }): JSX.Element {
  return (
    <Icon
      name={props.state === "merged" ? "git-merge" : props.state === "draft" ? "git-pull-request-draft" : "git-pull-request"}
      size={13}
      color={props.state === "merged" ? "status-merged" : "foreground-muted"}
    />
  );
}

/** The Pull request cell's gap between the number and the diff (the cell's gap-1.5). */
const PULL_GAP = 6;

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

function PullCell(props: { pull: TablePull | null; size: ReturnType<typeof workLineSize> }): JSX.Element {
  const diff = () => (props.pull ? diffCell(props.pull) : null);
  // "#n +a −b" shows whole, or "#n" alone when the diff doesn't fit: a number is never cut, and the item page has the
  // full diff. An unseen copy of the diff measures it; the number's own width is the rest of the row.
  const numberWidth = signal(0);
  const diffWidth = signal<number | null>(null);
  const diffShown = () => {
    const width = diffWidth();
    if (width === null) return false;
    const before = props.pull?.number ? numberWidth() + PULL_GAP : 0;
    return before + width < TABLE_COLUMN_WIDTH.pull;
  };
  return (
    <If when={props.pull} else={<Dash size={props.size} />}>
      {(pull) => (
        <>
          <If when={pull().number}>
            {(number) => (
              <View class="min-w-0 shrink flex-row items-center gap-1.5" onLayout={(event) => numberWidth.set(event.bounds.size.width)}>
                <PullGlyph state={pull().state} />
                <WorkText size={props.size} color="foreground-muted" style={TABULAR} numberOfLines={1} class="min-w-0 shrink">
                  {number()}
                </WorkText>
              </View>
            )}
          </If>
          <If when={diff()} else={<If when={pull().number === null}><Dash size={props.size} /></If>}>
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
                <If when={diffShown()} else={<If when={pull().number === null}><Dash size={props.size} /></If>}>
                  <DiffText counts={counts()} size={props.size} testID={`table-diff-${pull().ref}`} />
                </If>
              </>
            )}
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
    <>
      <Each of={people().slice(0, MAX_PEOPLE)} key={(login) => login}>
        {(login) => (
          <BoardAvatar
            login={login()}
            size={AVATAR_SIZE}
            bot={isBot(login())}
            small
            testID={`table-avatar-${login()}`}
          />
        )}
      </Each>
      <If when={people().length > MAX_PEOPLE}>
        <WorkText size={props.size} color="foreground-muted" style={TABULAR} numberOfLines={1}>
          {`+${people().length - MAX_PEOPLE}`}
        </WorkText>
      </If>
    </>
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

function RowPress(props: {
  row: ItemRow;
  height: number;
  columns: readonly TableColumnId[];
  login: string | null;
  tint: boolean;
  pulls: ReadonlyMap<string, BoardItem>;
  sessions: () => ReadonlyMap<string, BoardSession[]>;
  onOpenItem: (ref: string) => void;
}): JSX.Element {
  const sizes = lines();
  const entry = () => props.row.entry;
  const value = () => boardItem(entry());
  const pull = () => rowPull(entry(), props.pulls);
  const closed = () => {
    const item = value();
    return item !== null && (item.state === "closed" || item.state === "merged");
  };
  const glyph = () => {
    const item = value();
    return item ? kindGlyph(item) : { name: "circle" as const, color: "foreground-muted" as const };
  };
  const has = (id: TableColumnId) => props.columns.includes(id);
  const review = () => {
    const current = pull();
    return current ? reviewCell(current) : null;
  };
  const session = () => {
    const item = value();
    return item ? props.sessions().get(item.ref.toLowerCase())?.[0] : undefined;
  };
  const age = () => describeCompactTimeAgo(entry().item.updated, nowMinute()).label;
  const number = () => {
    const item = value();
    return item ? `#${item.number} ` : "";
  };
  return (
    <Pressable
      role="button"
      accessibilityLabel={`${number()}${entry().item.title}`.trim()}
      testID={value() ? `table-row-${value()!.ref}` : `table-row-draft-${entry().id}`}
      disabled={!value()}
      focusRing="inside"
      class={cx(
        "flex-row items-center gap-3 rounded-(--radius-container) px-3",
        props.row.mine && props.tint
          ? "bg-interaction-highlight hover:bg-surface2 active:bg-surface2"
          : "hover:bg-interaction-highlight active:bg-interaction-highlight",
      )}
      style={{ height: props.height }}
      onPress={() => {
        const item = value();
        if (item) props.onOpenItem(item.ref);
      }}
    >
      <View class="min-w-0 flex-1 flex-row items-center gap-2">
        <Icon name={glyph().name} size={16} color={glyph().color} />
        <WorkText
          size={sizes.primary()}
          color={closed() ? "foreground-secondary" : "foreground"}
          numberOfLines={1}
          class="min-w-0 flex-1"
        >
          <WorkText size={sizes.primary()} color="foreground-muted" style={TABULAR}>
            {number()}
          </WorkText>
          {entry().item.title}
        </WorkText>
      </View>
      <If when={has("status")}>
        <Cell id="status">
          <StatusDot color={statusColor(props.row.color)} size={7} />
          <WorkText size={sizes.secondary()} color="foreground-secondary" numberOfLines={1} class="min-w-0 shrink">
            {props.row.status}
          </WorkText>
        </Cell>
      </If>
      <If when={has("assignee")}>
        <Cell id="assignee">
          <PeopleCell entry={entry()} login={props.login} size={sizes.secondary()} />
        </Cell>
      </If>
      <If when={has("pull")}>
        <Cell id="pull">
          <PullCell pull={pull()} size={sizes.secondary()} />
        </Cell>
      </If>
      <If when={has("checks")}>
        <Cell id="checks">
          <ChecksCell pull={pull()} size={sizes.secondary()} />
        </Cell>
      </If>
      <If when={has("review")}>
        <Cell id="review">
          <If when={review()}>{(pill) => <StatusBadge variant={pill().variant} label={pill().label} />}</If>
        </Cell>
      </If>
      <If when={has("session")}>
        <Cell id="session">
          <SessionCell session={session()} size={sizes.secondary()} />
        </Cell>
      </If>
      <If when={has("updated")}>
        <Cell id="updated">
          <WorkText size={sizes.secondary()} color="foreground-muted" style={TABULAR} numberOfLines={1}>
            {age()}
          </WorkText>
        </Cell>
      </If>
    </Pressable>
  );
}

function ItemRowView(props: {
  row: ItemRow;
  height: number;
  columns: readonly TableColumnId[];
  login: string | null;
  tint: boolean;
  pulls: ReadonlyMap<string, BoardItem>;
  sessions: () => ReadonlyMap<string, BoardSession[]>;
  onOpenItem: (ref: string) => void;
  hostId: string;
}): JSX.Element {
  const value = () => boardItem(props.row.entry);
  return (
    <View class="px-5">
      <If
        when={value()}
        else={
          <RowPress
            row={props.row}
            height={props.height}
            columns={props.columns}
            login={props.login}
            tint={props.tint}
            pulls={props.pulls}
            sessions={props.sessions}
            onOpenItem={props.onOpenItem}
          />
        }
      >
        {(item) => (
          <ItemActionsMenu hostId={props.hostId} item={item()} mode="context">
            <RowPress
              row={props.row}
              height={props.height}
              columns={props.columns}
              login={props.login}
              tint={props.tint}
              pulls={props.pulls}
              sessions={props.sessions}
              onOpenItem={props.onOpenItem}
            />
          </ItemActionsMenu>
        )}
      </If>
    </View>
  );
}

function GroupRowView(props: { row: GroupRow; onToggle: (row: GroupRow) => void }): JSX.Element {
  const slug = () => columnSlug(props.row.name);
  const touch = () => controlSizing() === "touch";
  return (
    <View class="px-5">
      <Pressable
        role="button"
        expanded={!props.row.folded}
        accessibilityLabel={`${props.row.name}, ${props.row.count}`}
        testID={`table-group-${slug()}`}
        focusRing="inside"
        highlight="interaction"
        class="mt-2 flex-row items-center gap-2 rounded-(--radius-container) px-3"
        style={{ minHeight: touch() ? 44 : 36 }}
        onPress={() => props.onToggle(props.row)}
      >
        <Icon name={props.row.folded ? "chevron-right" : "chevron-down"} size={14} color="foreground-muted" />
        <StatusDot color={statusColor(props.row.color)} size={8} />
        <UiText size="sm" weight="medium" color="foreground-secondary" numberOfLines={1} class="min-w-0 shrink">
          {props.row.name}
        </UiText>
        <UiText size="xs" color="foreground-muted" style={TABULAR} numberOfLines={1} testID={`table-count-${slug()}`}>
          {String(props.row.count)}
        </UiText>
      </Pressable>
    </View>
  );
}

function MoreRowView(props: { row: MoreRow; onExpand: (option: string | null) => void }): JSX.Element {
  const slug = () => columnSlug(props.row.name);
  const touch = () => controlSizing() === "touch";
  return (
    <View class="px-5">
      <Pressable
        role="button"
        accessibilityLabel={`Show ${props.row.hidden} more in ${props.row.name}`}
        testID={`table-more-${slug()}`}
        focusRing="inside"
        highlight="interaction"
        hitSlop={touch() ? undefined : verticalHitSlop(32, "pointer")}
        class="flex-row items-center rounded-(--radius-container)"
        style={{ minHeight: touch() ? 44 : 32, paddingLeft: TABLE_ROW_PAD + 16 + 8 }}
        onPress={() => props.onExpand(props.row.option)}
      >
        <UiText control size="xs" color="foreground-muted" numberOfLines={1}>
          {`Show ${props.row.hidden} more`}
        </UiText>
      </Pressable>
    </View>
  );
}

function HeaderRow(props: { columns: readonly TableColumnId[] }): JSX.Element {
  return (
    <View
      class="mx-5 h-8 shrink-0 flex-row items-center gap-3 border-b border-border-over-page px-3"
      testID="project-table-header"
    >
      <View class="min-w-0 flex-1">
        <UiText size="xs" weight="medium" color="foreground-muted" numberOfLines={1}>
          Title
        </UiText>
      </View>
      <Each of={props.columns} key={(id) => id}>
        {(id) => (
          <Cell id={id()} testID={`project-table-head-${id()}`}>
            <UiText size="xs" weight="medium" color="foreground-muted" numberOfLines={1}>
              {TABLE_COLUMN_TITLES[id()]}
            </UiText>
          </Cell>
        )}
      </Each>
    </View>
  );
}

export function ProjectTable(props: {
  hostId: string;
  response: BoardProjectResponse;
  mineOnly: boolean;
  onOpenItem: (ref: string) => void;
  onExpand: (option: string | null) => void;
}): JSX.Element {
  const core = useCore();
  const sessions = computed(() => sessionsByRef(core));
  const sizes = lines();
  // The table's own measured width: the columns that fit are its decision, not the window's.
  const width = signal(0);
  // Folding the user chose, by group; kept in memory only.
  const folds = signal<ReadonlyMap<string, boolean>>(new Map());
  const rows = computed(() => tableRows(props.response, props.mineOnly, folds()));
  const columns = computed(() => tableColumns(width()));
  const pulls = computed(() => pullsByRef(props.response));
  const toggle = (row: GroupRow) => folds.set(new Map(folds()).set(foldKey(row.option), !row.folded));
  return (
    <View
      class="min-h-0 flex-1 flex-col"
      onLayout={(event) => width.set(Math.round(event.bounds.size.width))}
      testID="project-table"
    >
      <If when={width() > 0}>
        <HeaderRow columns={columns()} />
        <List
          each={rows()}
          keyExtractor={(row) => row.key}
          estimatedItemSize={sizes.height()}
          class="min-h-0 flex-1"
          contentClass="pb-6"
          testID="project-table-list"
        >
          {(row) => (
            <If
              when={row().type === "item" ? (row() as ItemRow) : undefined}
              else={
                <If
                  when={row().type === "group" ? (row() as GroupRow) : undefined}
                  else={<MoreRowView row={row() as MoreRow} onExpand={props.onExpand} />}
                >
                  {(group) => <GroupRowView row={group()} onToggle={toggle} />}
                </If>
              }
            >
              {(item) => (
                <ItemRowView
                  row={item()}
                  height={sizes.height()}
                  columns={columns()}
                  login={props.response.login}
                  tint={!props.mineOnly}
                  pulls={pulls()}
                  sessions={sessions}
                  onOpenItem={props.onOpenItem}
                  hostId={props.hostId}
                />
              )}
            </If>
          )}
        </List>
      </If>
    </View>
  );
}
