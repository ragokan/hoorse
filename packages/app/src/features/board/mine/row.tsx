// One My work row (the mockup's `.lr`): the kind glyph, "#n title" (book; one line wide, two on the phone), the meta line
// (repository · reason · project Status or "waits on #702"), and trailing the checks figure, the first requested
// user's avatar (a team has none) and the age. A promoted row shows its session's newest need under it; a shipped issue's merged PRs
// sit 30 pt in. The row opens the item; its context menu (long press on the phone) is the item menu.
import { View } from "nsh";
import type { BoardItem } from "@hoorse/protocol/board";
import { describeCompactTimeAgo, nowMinute } from "../../../core";
import { cx, Icon, StatusDot, type ColorToken, type IconName, PRESSABLE_FOCUS_RING, sizingClass } from "../../../ui";
import { clockTime } from "../../work/format";
import { WorkText } from "../../work/text";
import { boardLine } from "../line";
import { ItemActionsMenu } from "../actions/menu";
import { BoardAvatar } from "../avatar";
import { diffWords } from "../item/format";
import { reasonText, repoName, rowReviewer, type MineItem } from "../mine";
import { statusColor } from "../project/model";

const TABULAR = { fontVariant: ["tabular-nums" as const] };

/** The glyph and color of an item's kind and state. */
export function kindGlyph(item: Pick<BoardItem, "kind" | "state">): { name: IconName; color: ColorToken } {
  if (item.kind === "pr") {
    if (item.state === "merged") return { name: "git-merge", color: "status-merged" };
    if (item.state === "draft") return { name: "git-pull-request-draft", color: "foreground-muted" };
    if (item.state === "closed") return { name: "git-pull-request", color: "status-dot-danger" };
    return { name: "git-pull-request", color: "status-dot-success" };
  }
  return item.state === "open" ? { name: "circle-dot", color: "status-dot-success" } : { name: "circle-check", color: "status-merged" };
}

/** "#702" of "owner/repo#702". */
function refNumber(ref: string): string {
  const at = ref.lastIndexOf("#");
  return at >= 0 ? ref.slice(at) : ref;
}

/** The checks figure: a dot in the checks' color and passed/total. */
export function ChecksFigure(props: { checks: NonNullable<BoardItem["checks"]> }) {
  const color = () =>
    props.checks.state === "fail" ? "bg-status-dot-danger" : props.checks.state === "pass" ? "bg-status-dot-success" : "bg-status-dot-running";
  return (
    <View class="flex-row items-center gap-1" accessibilityLabel={`Checks ${props.checks.passed} of ${props.checks.total} passed`}>
      <View class={cx("size-[6px] rounded-(--radius-round)", color())} />
      <WorkText size={boardLine("secondary")} color="foreground-muted" style={TABULAR}>
        {`${props.checks.passed}/${props.checks.total}`}
      </WorkText>
    </View>
  );
}

function Separator() {
  return (
    <WorkText size={boardLine("secondary")} color="foreground-muted" class="opacity-60">
      ·
    </WorkText>
  );
}

/** "+412 −268" in green and red, with thousands separators. */
export function DiffFigure(props: { item: Pick<BoardItem, "added" | "removed"> }) {
  return (
    <If when={diffWords(props.item)}>
      {(diff) => (
        <View class="flex-row items-center gap-1">
          <WorkText size={boardLine("secondary")} color="status-dot-success" style={TABULAR}>
            {diff().added}
          </WorkText>
          <WorkText size={boardLine("secondary")} color="status-dot-danger" style={TABULAR}>
            {diff().removed}
          </WorkText>
        </View>
      )}
    </If>
  );
}

export function MineRowView(props: { hostId: string; item: MineItem; login: string | null; nested: boolean; compact: boolean; onOpen: (ref: string) => void }) {
  const entry = () => props.item.entry;
  const item = () => entry().item;
  const glyph = () => kindGlyph(item());
  const reviewer = () => rowReviewer(item());
  // A merged PR nested under its shipped issue says when it merged (17:25), the others how long ago.
  const age = () =>
    props.nested && item().closed !== undefined
      ? clockTime(item().closed!)
      : describeCompactTimeAgo(entry().group === "shipped" ? (item().closed ?? item().updated) : item().updated, nowMinute()).label;
  // A PR still waiting for its first review shows its size, as the mockup's "no review yet" rows.
  const unreviewed = () => entry().reason === "in-review" && !item().reviews?.some((review) => !review.bot);
  const failing = () => entry().reason === "checks-failing";
  const titleSize = () => boardLine(props.nested ? "secondary" : "primary");
  return (
    <View class={props.nested ? "pl-[30px]" : undefined}>
      <ItemActionsMenu hostId={props.hostId} item={item()} mode="context">
        <View
          role="button"
          focusable
          accessibilityLabel={`${refNumber(item().ref)} ${item().title}`}
          testID={`board-row-${item().ref}`}
          class={cx(
            "flex-row items-start gap-[11px] rounded-(--radius-container) px-2.5 hover:bg-surface1 active:bg-surface2",
            props.nested ? "py-1" : "py-2",
            sizingClass("min-h", { touch: 44, pointer: 28 }),
            PRESSABLE_FOCUS_RING.inside,
          )}
          onPress={() => props.onOpen(item().ref)}
        >
          <View class="pt-[2px]">
            <Icon name={glyph().name} size={props.nested ? 14 : 16} color={glyph().color} />
          </View>
          <View class="min-w-0 flex-1 gap-[3px]">
            <WorkText size={titleSize()} color={props.nested ? "foreground-secondary" : "foreground"} numberOfLines={props.compact ? 2 : 1}>
              <WorkText size={titleSize()} color="foreground-muted">
                {refNumber(item().ref) + " "}
              </WorkText>
              {item().title}
            </WorkText>
            <If when={!props.nested}>
              <View class="min-h-[18px] flex-row flex-wrap items-center gap-1.5" testID={`board-row-meta-${item().ref}`}>
                <WorkText size={boardLine("secondary")} color="foreground-muted">
                  {repoName(item().repo)}
                </WorkText>
                <Separator />
                <WorkText size={boardLine("secondary")} color={failing() ? "status-danger-text" : "foreground-muted"}>
                  {reasonText(entry(), props.login)}
                </WorkText>
                <If when={item().project?.status}>
                  {(status) => (
                    <>
                      <Separator />
                      <View class="flex-row items-center gap-1">
                        <StatusDot color={statusColor(item().project?.color)} size={6} />
                        <WorkText size={boardLine("secondary")} color="foreground-muted">
                          {status()}
                        </WorkText>
                      </View>
                    </>
                  )}
                </If>
                <If when={unreviewed() && diffWords(item())}>
                  <Separator />
                  <DiffFigure item={item()} />
                </If>
                <If when={props.compact ? item().checks : undefined}>
                  {(checks) => (
                    <>
                      <Separator />
                      <ChecksFigure checks={checks()} />
                    </>
                  )}
                </If>
                <If when={entry().waitsOn}>
                  {(ref) => (
                    <>
                      <Separator />
                      <WorkText size={boardLine("secondary")} color="foreground-muted">
                        {"waits on " + refNumber(ref())}
                      </WorkText>
                    </>
                  )}
                </If>
              </View>
            </If>
            <If when={props.item.need}>
              {(need) => (
                <View class="mt-1 flex-row items-start gap-2 rounded-(--radius-container) bg-status-pill-idle-tint px-2.5 py-[7px]" testID={`board-row-need-${item().ref}`}>
                  <View class="mt-[6px] size-[6px] rounded-(--radius-round) bg-accent" />
                  <View class="min-w-0 flex-1">
                    <WorkText size={boardLine("secondary")} color="foreground" numberOfLines={3}>
                      {need().title}
                    </WorkText>
                    <WorkText size={boardLine("secondary")} color="foreground-muted" numberOfLines={1}>
                      {`Needs you, from ${need().session.title} · ${describeCompactTimeAgo(need().created, nowMinute()).label}`}
                    </WorkText>
                  </View>
                </View>
              )}
            </If>
          </View>
          <View class="shrink-0 flex-row items-center gap-2 pt-[1px]">
            <If when={!props.compact && !props.nested ? item().checks : undefined}>{(checks) => <ChecksFigure checks={checks()} />}</If>
            <If when={!props.compact && !props.nested && item().kind === "issue" && item().comments > 0}>
              <View class="flex-row items-center gap-1">
                <Icon name="message-square" size={12} color="foreground-muted" />
                <WorkText size={boardLine("secondary")} color="foreground-muted" style={TABULAR}>
                  {String(item().comments)}
                </WorkText>
              </View>
            </If>
            <If when={props.compact ? undefined : reviewer()}>{(login) => <BoardAvatar login={login()} />}</If>
            <WorkText size={boardLine("secondary")} color="foreground-muted" style={TABULAR}>
              {age()}
            </WorkText>
          </View>
        </View>
      </ItemActionsMenu>
    </View>
  );
}