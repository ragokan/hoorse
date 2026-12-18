// One My work row (the mockup's `.lr`): the kind glyph, "#n title" (book; one line wide, two on the phone), the meta line
// (repository · reason · project Status or "waits on #702"), and trailing the checks figure, the first requested
// reviewer's initial and the age. A promoted row shows its session's newest need under it; a shipped issue's merged PRs
// sit 30 pt in. The row opens the item; its context menu (long press on the phone) is the item menu.
import { View } from "nsh";
import type { BoardItem } from "@hoorse/protocol/board";
import { describeCompactTimeAgo, nowMinute } from "../../../core";
import { cx, Icon, UiText, type ColorToken, type IconName, PRESSABLE_FOCUS_RING, sizingClass } from "../../../ui";
import { ItemActionsMenu } from "../actions/menu";
import { reasonText, repoName, type MineItem } from "../mine";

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

/** A person's 18 pt initial square (no avatar images in v1). */
export function Initial(props: { login: string }) {
  return (
    <View class="size-[18px] items-center justify-center rounded-(--radius-small) bg-surface4" accessibilityLabel={props.login}>
      <UiText size="xs" weight="medium" color="foreground">
        {(props.login[0] ?? "?").toUpperCase()}
      </UiText>
    </View>
  );
}

/** The checks figure: a dot in the checks' color and passed/total. */
export function ChecksFigure(props: { checks: NonNullable<BoardItem["checks"]> }) {
  const color = () =>
    props.checks.state === "fail" ? "bg-status-dot-danger" : props.checks.state === "pass" ? "bg-status-dot-success" : "bg-status-dot-running";
  return (
    <View class="flex-row items-center gap-1" accessibilityLabel={`Checks ${props.checks.passed} of ${props.checks.total} passed`}>
      <View class={cx("size-[6px] rounded-(--radius-round)", color())} />
      <UiText size="xs" color="foreground-muted" style={TABULAR}>
        {`${props.checks.passed}/${props.checks.total}`}
      </UiText>
    </View>
  );
}

function Separator() {
  return (
    <UiText size="xs" color="foreground-muted" class="opacity-60">
      ·
    </UiText>
  );
}

export function MineRowView(props: { hostId: string; item: MineItem; nested: boolean; compact: boolean; onOpen: (ref: string) => void }) {
  const entry = () => props.item.entry;
  const item = () => entry().item;
  const glyph = () => kindGlyph(item());
  const reviewer = () => item().requested?.[0];
  const age = () => describeCompactTimeAgo(entry().group === "shipped" ? (item().closed ?? item().updated) : item().updated, nowMinute()).label;
  const failing = () => entry().reason === "checks-failing";
  const titleSize = () => (props.compact ? "base" : "sm");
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
            <UiText
              size={props.nested ? "xs" : titleSize()}
              weight="book"
              color={props.nested ? "foreground-secondary" : "foreground"}
              numberOfLines={props.compact ? 2 : 1}
            >
              <UiText size={props.nested ? "xs" : titleSize()} weight="book" color="foreground-muted">
                {refNumber(item().ref) + " "}
              </UiText>
              {item().title}
            </UiText>
            <If when={!props.nested}>
              <View class="min-h-[18px] flex-row flex-wrap items-center gap-1.5" testID={`board-row-meta-${item().ref}`}>
                <UiText size="xs" color="foreground-muted">
                  {repoName(item().repo)}
                </UiText>
                <Separator />
                <UiText size="xs" color={failing() ? "status-danger-text" : "foreground-muted"}>
                  {reasonText(entry())}
                </UiText>
                <If when={item().project?.status}>
                  {(status) => (
                    <>
                      <Separator />
                      <View class="flex-row items-center gap-1">
                        <View class="size-[6px] rounded-(--radius-round) bg-foreground-muted" />
                        <UiText size="xs" color="foreground-muted">
                          {status()}
                        </UiText>
                      </View>
                    </>
                  )}
                </If>
                <If when={entry().waitsOn}>
                  {(ref) => (
                    <>
                      <Separator />
                      <UiText size="xs" color="foreground-muted">
                        {"waits on " + refNumber(ref())}
                      </UiText>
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
                    <UiText size="xs" weight="book" color="foreground" numberOfLines={3}>
                      {need().title}
                    </UiText>
                    <UiText size="xs" color="foreground-muted" numberOfLines={1}>
                      {`Needs you, from ${need().session.title} · ${describeCompactTimeAgo(need().created, nowMinute()).label}`}
                    </UiText>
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
                <UiText size="xs" color="foreground-muted" style={TABULAR}>
                  {String(item().comments)}
                </UiText>
              </View>
            </If>
            <If when={props.compact ? undefined : reviewer()}>{(login) => <Initial login={login()} />}</If>
            <UiText size="xs" color="foreground-muted" style={TABULAR}>
              {age()}
            </UiText>
          </View>
        </View>
      </ItemActionsMenu>
    </View>
  );
}