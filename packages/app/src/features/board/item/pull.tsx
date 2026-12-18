// The pull request's cards: the PR itself (branch, size, review, merge) and its Checks, failing first with the passes folded.
// They reuse the Work card's marks (the checks dot and ring) and words (REVIEW_LABEL, MERGE_LABEL), so a check or a review reads
// the same in both places.
import { signal, View, type JSX } from "nsh";
import type { BoardCheck, BoardItem, BoardPull } from "@hoorse/protocol/board";
import { MERGE_LABEL } from "@hoorse/protocol/work";
import { controlSizing, Icon, Pressable, UiText, cx } from "../../../ui";
import { TABULAR, WorkText } from "../../work/text";
import { boardLine } from "../line";
import { openRepositoryUrl } from "../../work/actions";
import { ChecksDot, ChecksRing } from "../../work/link-row";
import { Markdown } from "../../timeline";
import { DiffFigure } from "../figures";
import { formatNumber } from "../../../core/ext/format";
import { checkRows, checksNote, diffWords, duration, prExcerpt, reviewLine } from "./format";

/** A card: the mockup's `.card` (`surface1`, its ring the line over the page, 12 pt corners). */
export function Card(props: { testID?: string; children?: JSX.Element }): JSX.Element {
  return (
    <View class="flex-col gap-[2px] rounded-(--radius-container) border border-border-accent-over-page bg-surface1 p-[12px]" testID={props.testID}>
      {props.children}
    </View>
  );
}

/** A card's head: a glyph and its title (medium) on the left, a quiet note on the right. */
export function CardHead(props: { title: string; note?: string | null; icon?: JSX.Element; trailing?: JSX.Element | undefined; testID?: string }): JSX.Element {
  return (
    <View class="mb-[6px] flex-row items-center gap-[8px]">
      {props.icon}
      <UiText size="sm" weight="medium" color="foreground-secondary" numberOfLines={1} class="min-w-0 shrink" testID={props.testID}>
        {props.title}
      </UiText>
      <If when={props.trailing}>
        <View class="ml-auto shrink-0 flex-row items-center gap-[6px]">{props.trailing}</View>
      </If>
      <If when={props.note}>
        {(note) => (
          <UiText size="xs" color="foreground-muted" numberOfLines={1} class={cx("shrink-0", !props.trailing && "ml-auto")} style={TABULAR}>
            {note()}
          </UiText>
        )}
      </If>
    </View>
  );
}

/** A row of a card: 28 pt on a pointer, 44 on touch, a leading mark and its text. */
function CardRow(props: { onPress?: () => void; label?: string; testID?: string; children?: JSX.Element }): JSX.Element {
  const touch = () => controlSizing() === "touch";
  return (
    <If
      when={props.onPress}
      else={
        <View class={cx("flex-row items-center gap-[8px]", touch() ? "min-h-[44px]" : "min-h-[28px]")} testID={props.testID}>
          {props.children}
        </View>
      }
    >
      {(press) => (
        <Pressable
          class={cx("flex-row items-center gap-[8px] rounded-(--radius-small) hover:bg-interaction-highlight active:bg-interaction-highlight", touch() ? "min-h-[44px]" : "min-h-[28px]")}
          focusRing="inside"
          accessibilityLabel={props.label}
          testID={props.testID}
          onPress={press()}
        >
          {props.children}
        </Pressable>
      )}
    </If>
  );
}

function CheckMark(props: { state: BoardCheck["state"] }): JSX.Element {
  return (
    <View class="w-[14px] shrink-0 items-center justify-center">
      <If when={props.state === "pending"} else={
        <If when={props.state === "skipped"} else={<ChecksDot state={props.state === "pass" ? "pass" : "fail"} />}>
          <View class="size-[6px] shrink-0 rounded-(--radius-round) bg-foreground-muted" />
        </If>
      }>
        <ChecksRing />
      </If>
    </View>
  );
}

const CHECK_WORD: Record<BoardCheck["state"], string> = { fail: "failed", pending: "running", pass: "passed", skipped: "skipped" };

function CheckRow(props: { check: BoardCheck }): JSX.Element {
  const check = () => props.check;
  const right = () => {
    const run = check();
    if (run.state === "pass" && run.seconds !== undefined) return duration(run.seconds);
    return CHECK_WORD[run.state];
  };
  return (
    <CardRow
      label={`${check().name}, ${CHECK_WORD[check().state]}`}
      testID={`board-check-${check().name}`}
      onPress={check().url ? () => openRepositoryUrl(check().url) : undefined}
    >
      <CheckMark state={check().state} />
      <WorkText size={boardLine("secondary")} color={check().state === "fail" ? "foreground" : "foreground-secondary"} numberOfLines={1} class="min-w-0 flex-1">
        {check().name}
      </WorkText>
      <WorkText size={boardLine("secondary")} color={check().state === "fail" ? "status-dot-danger" : "foreground-muted"} numberOfLines={1} class="shrink-0" style={TABULAR}>
        {right()}
      </WorkText>
    </CardRow>
  );
}

/**
 * The checks as rows: failing first, then pending and a few passes, the rest folded into one line that a press unfolds. `compact`
 * (the phone sheet) lists only what needs a look and folds every pass ("14 more checks passed"); the wide card keeps passes in view
 * ("+ 8 more passed").
 */
export function ChecksList(props: { runs: readonly BoardCheck[]; compact?: boolean }): JSX.Element {
  const expanded = signal(false);
  const rows = () => checkRows(props.runs, expanded(), props.compact ? 0 : undefined);
  const foldText = () => {
    const { folded, foldedPassed } = rows();
    if (props.compact) return `${folded} more ${folded === 1 ? "check" : "checks"} ${foldedPassed ? "passed" : "not shown"}`;
    return `+ ${folded} more${foldedPassed ? " passed" : ""}`;
  };
  return (
    <>
      <Each of={rows().rows} key={(check) => check.name}>
        {(check) => <CheckRow check={check()} />}
      </Each>
      <If when={rows().folded > 0 && !expanded()}>
        <CardRow label={foldText()} testID="board-checks-fold" onPress={() => expanded.set(true)}>
          <View class="w-[14px] shrink-0 items-center justify-center">
            <If when={props.compact && rows().foldedPassed}>
              <ChecksDot state="pass" />
            </If>
          </View>
          <WorkText size={boardLine("secondary")} color="foreground-muted" numberOfLines={1} class="min-w-0 flex-1">
            {foldText()}
          </WorkText>
        </CardRow>
      </If>
    </>
  );
}

/** The Checks card of the wide page. */
export function ChecksCard(props: { runs: readonly BoardCheck[] }): JSX.Element {
  return (
    <If when={props.runs.length > 0}>
      <Card testID="board-checks">
        <CardHead title="Checks" note={checksNote(props.runs)} testID="board-checks-title" />
        <ChecksList runs={props.runs} />
      </Card>
    </If>
  );
}

/** The review's mark: green when approved, orange for requested changes, a ring while it waits. */
function ReviewMark(props: { review: BoardItem["review"] }): JSX.Element {
  return (
    <View class="w-[14px] shrink-0 items-center justify-center">
      <If when={props.review === "approved"} else={
        <If when={props.review === "changes"} else={<Icon name="circle" size={12} color="foreground-muted" />}>
          <Icon name="circle-alert" size={12} color="status-dot-warning" />
        </If>
      }>
        <Icon name="circle-check" size={12} color="status-dot-success" />
      </If>
    </View>
  );
}

/** The pull request's review and merge state as the card's rows (the phone's checks card holds them too). */
export function ReviewRows(props: { pull: BoardPull; merge?: boolean }): JSX.Element {
  const item = () => props.pull.item;
  const open = () => item().state === "open" || item().state === "draft";
  return (
    <>
      <If when={open()}>
        <CardRow testID="board-review">
          <ReviewMark review={item().review} />
          <WorkText size={boardLine("secondary")} color="foreground-secondary" numberOfLines={2} class="min-w-0 flex-1">
            {reviewLine(item(), props.pull.reviews)}
          </WorkText>
        </CardRow>
      </If>
      <If when={open() && props.merge ? item().merge : undefined}>
        {(merge) => (
          <CardRow testID="board-merge">
            <View class="w-[14px] shrink-0" />
            <WorkText size={boardLine("secondary")} color="foreground-muted" numberOfLines={1} class="min-w-0 flex-1">
              {MERGE_LABEL[merge()]}
            </WorkText>
          </CardRow>
        )}
      </If>
    </>
  );
}

/** The pull request card: its number and size, its branch, its review and merge state. */
export function PullCard(props: { pull: BoardPull }): JSX.Element {
  const item = () => props.pull.item;
  const diff = () => diffWords(item());
  const files = () => props.pull.files;
  const note = () => {
    const count = files();
    if (!count) return null;
    return `${diff() ? "· " : ""}${formatNumber(count, 0)} ${count === 1 ? "file" : "files"}`;
  };
  return (
    <Card testID="board-pull">
      <CardHead
        title={`Pull request #${item().number}`}
        note={note()}
        trailing={diff() ? <DiffFigure item={item()} /> : undefined}
        icon={<Icon name="git-pull-request" size={14} color={item().state === "merged" ? "status-merged" : "foreground-muted"} />}
        testID="board-pull-title"
      />
      <If when={item().title}>
        <WorkText size={boardLine("primary")} color="foreground" numberOfLines={2} class="pb-[4px]" testID="board-pull-pr-title">
          {item().title}
        </WorkText>
      </If>
      <If when={props.pull.head}>
        {(head) => (
          <CardRow testID="board-pull-branch">
            <View class="w-[14px] shrink-0 items-center justify-center">
              <Icon name="git-branch" size={13} color="foreground-muted" />
            </View>
            <WorkText size={boardLine("secondary")} color="foreground-secondary" mono numberOfLines={1} class="min-w-0 flex-1">
              {props.pull.base ? `${head()} → ${props.pull.base}` : head()}
            </WorkText>
          </CardRow>
        )}
      </If>
      <ReviewRows pull={props.pull} merge />
      <FromThePr body={props.pull.body} />
    </Card>
  );
}

/** An issue page's "From the PR": the closing PR description's first plain paragraph, at the content size. */
function FromThePr(props: { body: string | undefined }): JSX.Element {
  return (
    <If when={prExcerpt(props.body)}>
      {(text) => (
        <View class="mt-[6px] flex-col gap-[4px] border-t border-border-over-page pt-[8px]" testID="board-pull-from">
          <UiText size="xs" weight="medium" color="foreground-secondary">
            From the PR
          </UiText>
          <Markdown text={text()} selectable testID="board-pull-from-text" />
        </View>
      )}
    </If>
  );
}

/** The phone sheet's one status card: the checks that need a look, the passes in one line, then the review. */
export function PullStatusCard(props: { pull: BoardPull }): JSX.Element {
  return (
    <Card testID="board-pull-status">
      <ChecksList runs={props.pull.checkRuns} compact />
      <ReviewRows pull={props.pull} />
      <FromThePr body={props.pull.body} />
    </Card>
  );
}
