// A Project card: the mockup's kcard. Kind, number, a quiet pill past 14 days, comments, assignees'
// initials, the title (book, 3 lines), up to 3 labels, a pull request's own checks and review (or the done
// line for a finished item) and the session chip from sessionsByRef. An issue's pull requests (`closedBy`)
// sit under it as rows of their own, each opening its pull request. Press opens the item; its context menu
// is the ItemActionsMenu slot.
import { View, type JSX } from "nsh";
import { describeCompactTimeAgo, folderName, nowMinute, projectIdentityKey } from "../../../core";
import {
  Icon,
  Pressable,
  ProjectIcon,
  StatusBadge,
  StatusDot,
  StatusRing,
  UiText,
  workFontSizes,
  cx,
  type StatusBadgeVariant,
} from "../../../ui";
import type { BoardPrRef, BoardProjectItem } from "@hoorse/protocol/board";
import { checksLabel } from "@hoorse/protocol/work";
import { lineHeightOf } from "../../../ui/appearance";
import { WorkText } from "../../work/text";
import { ItemActionsMenu } from "../actions/menu";
import { boardLine } from "../line";
import { DiffFigure, kindGlyph } from "../figures";
import { BoardAvatar, isViewer } from "../avatar";
import { spansFolders, type BoardSession } from "../sessions";
import { isQuiet } from "./model";
import { TABULAR } from "./tab";

type BoardItemValue = Extract<BoardProjectItem["item"], { ref: string }>;
type ChecksValue = NonNullable<BoardItemValue["checks"]>;
type ReviewValue = NonNullable<BoardItemValue["review"]>;

const AVATAR_SIZE = 18;

function refNumber(ref: string): string {
  const at = ref.lastIndexOf("#");
  return at >= 0 ? ref.slice(at) : ref;
}

/** The pull requests that show under an issue's card: the ones that close it. */
function cardPulls(entry: BoardProjectItem): BoardPrRef[] {
  const value = entry.item;
  return value.kind === "issue" ? (value.closedBy ?? []) : [];
}

function reviewPill(review: ReviewValue | undefined, viewerReview: BoardItemValue["viewerReview"]): { label: string; variant: StatusBadgeVariant } | null {
  if (!review) return null;
  if (review === "approved") return { label: viewerReview === "approved" ? "Approved by you" : "Approved", variant: "success" };
  if (review === "changes") return { label: "Changes requested", variant: "error" };
  if (review === "required") return { label: "Review required", variant: "muted" };
  return { label: "No review", variant: "muted" };
}

function folderInitial(folder: string): string {
  const name = folderName(folder).trim();
  return name ? name.charAt(0).toUpperCase() : "/";
}

function isBot(login: string): boolean {
  return login.endsWith("[bot]") || login.endsWith("-bot");
}

function Checks(props: { checks: ChecksValue | undefined }): JSX.Element {
  const label = () => checksLabel(props.checks);
  const state = () => props.checks?.state ?? "pass";
  return (
    <If when={label()}>
      {(text) => (
        <View class="shrink-0 flex-row items-center gap-1">
          <If when={state() === "pending"} else={<StatusDot color={state() === "pass" ? "status-dot-success" : "status-dot-danger"} size={6} />}>
            <StatusRing />
          </If>
          <WorkText size={boardLine("secondary")} color="foreground-muted" style={TABULAR} numberOfLines={1}>
            {text()}
          </WorkText>
        </View>
      )}
    </If>
  );
}

function PrLine(props: {
  checks: ChecksValue | undefined;
  review: ReviewValue | undefined;
  viewerReview?: BoardItemValue["viewerReview"];
  /** The PR's own size. */
  diff?: Pick<BoardItemValue, "added" | "removed"> | undefined;
}): JSX.Element {
  const pill = () => reviewPill(props.review, props.viewerReview);
  return (
    <View class="flex-row flex-wrap items-center gap-2 border-t border-border-over-page pt-[7px]">
      <Checks checks={props.checks} />
      <If when={props.diff}>{(diff) => <DiffFigure item={diff()} />}</If>
      <If when={pill()}>{(value) => <StatusBadge variant={value().variant} label={value().label} />}</If>
    </View>
  );
}

function SessionChip(props: { session: BoardSession; compact: boolean; tile: boolean }): JSX.Element {
  const name = () => folderName(props.session.folder);
  const age = () => (props.session.running ? "now" : describeCompactTimeAgo(props.session.updated, nowMinute()).label);
  const hasNeeds = () => props.session.needs.length > 0;
  return (
    <View
      class="min-h-[26px] flex-row items-center gap-2 rounded-(--radius-control) border border-border-over-page bg-surface-well px-2 py-1"
      testID={`project-session-${props.session.sessionId}`}
    >
      <If when={props.tile}>
        <View testID={`project-session-tile-${props.session.sessionId}`}>
          <ProjectIcon initial={folderInitial(props.session.folder)} identityKey={projectIdentityKey(name())} size={14} />
        </View>
      </If>
      <WorkText size={boardLine("secondary")} color="foreground-unselected" numberOfLines={1} class="min-w-0 flex-1">
        {props.session.title}
      </WorkText>
      <If when={props.session.running} else={<StatusDot color={hasNeeds() ? "status-idle" : "foreground-muted"} size={6} />}>
        <StatusRing />
      </If>
      <WorkText size={boardLine("secondary")} color="foreground-muted" style={TABULAR} numberOfLines={1}>
        {age()}
      </WorkText>
    </View>
  );
}

function CardFace(props: {
  entry: BoardProjectItem;
  sessions: () => ReadonlyMap<string, BoardSession[]>;
  compact: boolean;
  login: string | null;
}): JSX.Element {
  const item = () => props.entry.item;
  const board = (): BoardItemValue | null => {
    const value = item();
    return value.kind === "draft" ? null : value;
  };
  const title = () => item().title;
  const updated = () => item().updated;
  const assignees = () => item().assignees;
  // Your own mark is left out: Mine/Team already says which cards are yours.
  const people = () => {
    const list = assignees();
    const value = board();
    const shown = list.length > 0 ? list : value?.author ? [value.author] : [];
    return shown.filter((login) => !isViewer(login, props.login)).slice(0, 3);
  };
  const kind = () => board()?.kind ?? "issue";
  const state = () => board()?.state ?? "open";
  const done = () => state() === "merged" || state() === "closed";
  const quietLabel = () => {
    const now = nowMinute();
    if (!isQuiet(updated(), now)) return null;
    return `quiet ${Math.round((now - updated()) / 86_400_000)}d`;
  };
  const comments = () => board()?.comments ?? 0;
  const labels = () => board()?.labels.slice(0, 3) ?? [];
  const showOwnPrLine = () => {
    const value = board();
    if (!value || value.kind !== "pr" || done()) return false;
    return Boolean(value.checks || value.review || value.added !== undefined);
  };
  // A done issue's merged pull requests are its rows below: the line says Done.
  const mergedLabel = () => {
    const value = board();
    if (!value) return "";
    if (value.kind === "pr") return value.state === "merged" ? "Merged" : "Closed";
    return "Done";
  };
  const mergedAge = () => {
    const value = board();
    if (!value) return "";
    return describeCompactTimeAgo(value.closed ?? value.updated, nowMinute()).label;
  };
  const linked = (): BoardSession | undefined => {
    const value = board();
    if (!value) return undefined;
    return props.sessions().get(value.ref.toLowerCase())?.[0];
  };
  const kindIcon = () => {
    if (kind() === "pr") return state() === "merged" ? "git-branch" : "git-pull-request";
    return state() === "closed" ? "circle-check" : "circle-dot";
  };
  // Open is green and merged purple; closed and draft stay muted.
  const kindColor = () => (state() === "merged" ? "status-merged" : state() === "open" ? "status-dot-success" : "foreground-muted");
  return (
    <>
      <View class="min-h-[18px] flex-row items-center gap-[6px]">
        <Icon name={kindIcon()} size={14} color={kindColor()} />
        <If when={board()}>
          {(value) => (
            <WorkText size={boardLine("secondary")} color="foreground-muted" style={TABULAR} numberOfLines={1}>
              {`#${value().number}`}
            </WorkText>
          )}
        </If>
        <If when={quietLabel()}>
          {(label) => <StatusBadge variant="warning" label={label()} />}
        </If>
        <If when={comments() > 0}>
          <View class="flex-row items-center gap-1">
            <Icon name="message-square" size={12} color="foreground-muted" />
            <WorkText size={boardLine("secondary")} color="foreground-muted" style={TABULAR} numberOfLines={1}>
              {comments()}
            </WorkText>
          </View>
        </If>
        <View class="min-w-0 flex-1" />
        <Each of={people()} key={(login) => login}>
          {(login) => <BoardAvatar login={login()} size={AVATAR_SIZE} bot={isBot(login())} small testID={`project-avatar-${login()}`} />}
        </Each>
      </View>
      <WorkText
        size={boardLine("primary")}
        style={{ lineHeight: lineHeightOf(workFontSizes()[boardLine("primary")], "ui") }}
        color={done() ? "foreground-secondary" : "foreground"}
        numberOfLines={3}
      >
        {title()}
      </WorkText>
      <If when={!done() && labels().length > 0}>
        <View class="flex-row flex-wrap items-center gap-1">
          <Each of={labels()} key={(label) => label}>
            {(label) => (
              <View class="rounded-(--radius-small) bg-status-pill-muted-tint px-1.5 py-0.5">
                <UiText size="xs" color="foreground-secondary" numberOfLines={1}>
                  {label()}
                </UiText>
              </View>
            )}
          </Each>
        </View>
      </If>
      <If when={showOwnPrLine()}>
        <PrLine checks={board()?.checks} review={board()?.review} viewerReview={board()?.viewerReview} diff={board() ?? undefined} />
      </If>
      <If when={done()}>
        <View class="flex-row items-center gap-[7px]">
          <Icon name="git-branch" size={13} color="status-merged" />
          <WorkText size={boardLine("secondary")} color="foreground-muted" numberOfLines={1} class="min-w-0 shrink">
            {mergedLabel()}
          </WorkText>
          <View class="min-w-0 flex-1" />
          <WorkText size={boardLine("secondary")} color="foreground-muted" style={TABULAR} numberOfLines={1}>
            {mergedAge()}
          </WorkText>
        </View>
      </If>
      <If when={done() ? undefined : linked()}>
        {(session) => <SessionChip session={session()} compact={props.compact} tile={spansFolders(props.sessions())} />}
      </If>
    </>
  );
}

function CardPress(props: {
  hostId: string;
  entry: BoardProjectItem;
  sessions: () => ReadonlyMap<string, BoardSession[]>;
  compact: boolean;
  login: string | null;
  onOpenItem?: (ref: string) => void;
}): JSX.Element {
  const ref = () => {
    const value = props.entry.item;
    return value.kind === "draft" ? null : value.ref;
  };
  const label = () => {
    const value = props.entry.item;
    return value.kind === "draft" ? value.title : `#${value.number} ${value.title}`;
  };
  return (
    <Pressable
      role="button"
      accessibilityLabel={label()}
      testID={ref() ? `project-card-${ref()}` : `project-card-draft-${props.entry.id}`}
      disabled={!props.onOpenItem}
      focusRing="inside"
      class={cx(
        "flex-col gap-[7px]",
        props.compact ? "px-3.5 py-3" : "px-3 py-2.5",
        props.onOpenItem && "hover:bg-surface2 active:bg-surface2",
      )}
      onPress={() => {
        const target = ref();
        if (target) props.onOpenItem?.(target);
      }}
    >
      <CardFace entry={props.entry} sessions={props.sessions} compact={props.compact} login={props.login} />
    </Pressable>
  );
}

/**
 * One of an issue's pull requests, under its card: the glyph in the pull request's state, "#702 title" on one line, and
 * while it is open its checks and review on a second. It opens the pull request.
 */
function PullRow(props: { pull: BoardPrRef; compact: boolean; onOpenItem: (ref: string) => void }): JSX.Element {
  const glyph = () => kindGlyph({ kind: "pr", state: props.pull.state });
  const number = () => refNumber(props.pull.ref);
  const open = () => props.pull.state === "open" || props.pull.state === "draft";
  const pill = () => (open() ? reviewPill(props.pull.review, undefined) : null);
  const line = () => open() && Boolean(checksLabel(props.pull.checks) || pill());
  return (
    <Pressable
      role="button"
      accessibilityLabel={`${number()} ${props.pull.title ?? ""}`.trim()}
      testID={`project-card-pull-${props.pull.ref}`}
      focusRing="inside"
      class={cx(
        "justify-center gap-1 border-t border-border-over-page hover:bg-surface2 active:bg-surface2",
        props.compact ? "min-h-[44px] px-3.5 py-2" : "px-3 py-[7px]",
      )}
      onPress={() => props.onOpenItem(props.pull.ref)}
    >
      <View class="flex-row items-center gap-[6px]">
        <Icon name={glyph().name} size={13} color={glyph().color} />
        <WorkText size={boardLine("secondary")} color={open() ? "foreground" : "foreground-secondary"} numberOfLines={1} class="min-w-0 flex-1">
          <WorkText size={boardLine("secondary")} color="foreground-muted" style={TABULAR}>
            {props.pull.title ? `${number()} ` : number()}
          </WorkText>
          {props.pull.title ?? ""}
        </WorkText>
      </View>
      <If when={line()}>
        <View class="flex-row flex-wrap items-center gap-2 pl-[19px]">
          <Checks checks={props.pull.checks} />
          <If when={pill()}>{(value) => <StatusBadge variant={value().variant} label={value().label} />}</If>
        </View>
      </If>
    </Pressable>
  );
}
export function ProjectCard(props: {
  hostId: string;
  entry: BoardProjectItem;
  sessions: () => ReadonlyMap<string, BoardSession[]>;
  compact: boolean;
  login: string | null;
  onOpenItem: (ref: string) => void;
}): JSX.Element {
  const board = (): BoardItemValue | null => {
    const value = props.entry.item;
    return value.kind === "draft" ? null : value;
  };
  return (
    <View class="overflow-hidden rounded-(--radius-container) border border-border-over-page bg-surface1">
      <If
        when={board()}
        else={
          <CardPress
            hostId={props.hostId}
            entry={props.entry}
            sessions={props.sessions}
            compact={props.compact}
            login={props.login}
          />
        }
      >
        {(item) => (
          <ItemActionsMenu hostId={props.hostId} item={item()} mode="context">
            <CardPress
              hostId={props.hostId}
              entry={props.entry}
              sessions={props.sessions}
              compact={props.compact}
              login={props.login}
              onOpenItem={props.onOpenItem}
            />
          </ItemActionsMenu>
        )}
      </If>
      <Each of={cardPulls(props.entry)} key={(pull) => pull.ref}>
        {(pull) => <PullRow pull={pull()} compact={props.compact} onOpenItem={props.onOpenItem} />}
      </Each>
    </View>
  );
}