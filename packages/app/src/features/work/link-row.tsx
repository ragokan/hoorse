// A Links row (issue or pull request, nested ones indented and dropping their parent's shared title
// prefix) and its unfoldable details block: failed check, review, merge, base, linked-by, watching, and the
// "Open on the Board" / "GitHub" actions, which a right-click or a held finger on the row also offers as a menu. The unfold state is kept per session (card-state.ts) and passed in by WorkCard.
//   Contract: ~/.local/state/hoorse/work-card/INTERFACES.md §9.3
import { createMotion, Easing, reduceMotion, signal, View, type JSX } from "nsh";
import {
  checksLabel,
  MERGE_LABEL,
  REVIEW_LABEL,
  shortRef,
  trimSharedPrefix,
  type WorkLink,
  type WorkStateResponse,
} from "@hoorse/protocol/work";
import { ContextMenu, Icon, MenuItem, Pressable, cx, workFontSizes } from "../../ui";
import { TABULAR, WorkText, WorkTooltip } from "./text";
import { indicatorPhase, indicatorSteps, MOTION, playOnSharedClock } from "../../ui/motion";
import { failingCount, linkStatus, linkedLabel, statusText, watchLabel, type LinkRowStatus, type StatusFigures } from "./format";
import { actionHitSlop } from "./press";


/** The `xs` size the 21 pt detail row was drawn for: the Mac's default. */
const DETAIL_ROW_XS = 12.5;

/** The glyph of a link kind: an issue's circle-dot, a pull request's git-pull-request. */
function kindGlyph(kind: WorkLink["kind"]) {
  return kind === "issue" ? "circle-dot" : "git-pull-request";
}

/** The "#675" part of a canonical "owner/repo#675" ref. */
export function refNumber(ref: string): string {
  const at = ref.lastIndexOf("#");
  return at >= 0 ? ref.slice(at) : ref;
}

/** The status dot colors of checks: pass green, fail red. */
export function ChecksDot(props: { state: "pass" | "fail" }) {
  return <View class={cx("size-[6px] shrink-0 rounded-(--radius-round)", props.state === "pass" ? "bg-status-dot-success" : "bg-status-dot-danger")} />;
}

const RING_STEPS = indicatorSteps(MOTION.statusRingPeriod);
const RING_SIZE = 9;
const RING_STROKE = 1.5;

/** The pending checks spinner: a 9 pt ring, 1.5 pt stroke, cyan head turning once per 900 ms in 27 steps; static with Reduce Motion. */
export function ChecksRing() {
  if (reduceMotion()) {
    return <View class="shrink-0 rounded-(--radius-round) border-status-dot-running" style={{ width: RING_SIZE, height: RING_SIZE, borderWidth: RING_STROKE, opacity: 0.6 }} />;
  }
  const turn = createMotion();
  const { step, remainingMs } = indicatorPhase(Date.now(), MOTION.statusRingPeriod, RING_STEPS);
  const angle = (at: number) => (at / RING_STEPS) * 360;
  playOnSharedClock(turn, remainingMs, { rotate: [angle(step), angle(step)] }, {
    keyframes: { rotate: [angle(step + 1), angle(step + 1) + 360] },
    duration: MOTION.statusRingPeriod,
    easing: Easing.steps(RING_STEPS),
    frameRate: 30,
  });
  return (
    <View class="relative shrink-0 items-center justify-center" style={{ width: RING_SIZE, height: RING_SIZE }}>
      <View class="absolute rounded-(--radius-round) border-status-dot-running" style={{ width: RING_SIZE, height: RING_SIZE, borderWidth: RING_STROKE, opacity: 0.22 }} />
      <View style={{ position: "absolute", width: RING_SIZE, height: RING_SIZE, transform: turn.transform }}>
        <View class="rounded-(--radius-round) border-transparent border-t-status-dot-running" style={{ width: RING_SIZE, height: RING_SIZE, borderWidth: RING_STROKE }} />
      </View>
    </View>
  );
}

/**
 * The status of a link row: words (state and review, a project Status), an issue's merged/total children and the checks ring or dot
 * with its count; or one of the composer list's state words. `stacked` is the line under the title: it takes the row's width (`room`, in
 * pt), and the failing count leaves the words where they would not fit.
 */
export function LinkRowStatusValue(props: { status: LinkRowStatus; stale?: boolean; stacked?: boolean; room?: number }): JSX.Element {
  const status = () => props.status;
  // The words with the failing count where the line has the room for it (an estimate of the text's width, 0.56 em a character), else without.
  const words = (value: StatusFigures): string | null => {
    if (!value.brief || !props.room) return value.words;
    const xs = workFontSizes().xs;
    const figures = (value.checks ? 18 + value.checks.label.length * 0.6 * xs : 0) + (value.count ? 24 : 0);
    return (value.words?.length ?? 0) * 0.56 * xs + figures <= props.room ? value.words : value.brief;
  };
  const figures = (): StatusFigures | null => (status().kind === "status" ? (status() as StatusFigures) : null);
  return (
    <View class={cx("flex-row items-center gap-x-[4px]", props.stacked ? "min-w-0 flex-wrap gap-y-[1px]" : "shrink-0", props.stale && "opacity-60")} testID="work-link-status">
      <If when={figures()}>
        {(value) => (
          <>
            <If when={value().merged}>
              <Icon name="git-branch" size={12} color="status-merged" />
            </If>
            <If when={words(value())}>
              {(text) => (
                <WorkText size="xs" color={value().tone ?? "foreground-secondary"} numberOfLines={1} class="min-w-0 shrink" testID="work-link-words">
                  {text()}
                </WorkText>
              )}
            </If>
            <View class="shrink-0 flex-row items-center gap-[4px]">
            <If when={value().count}>
              {(count) => (
                <>
                  <If when={value().words}>
                    <WorkText size="xs" color="foreground-muted" numberOfLines={1} class="shrink-0">
                      ·
                    </WorkText>
                  </If>
                  <WorkText size="xs" color="foreground-muted" style={TABULAR} numberOfLines={1} class="shrink-0" testID="work-link-count">
                    {`${count().merged}/${count().total}`}
                  </WorkText>
                </>
              )}
            </If>
            <If when={value().checks}>
              {(checks) => (
                <>
                  <If when={checks().state === "pending"} else={<ChecksDot state={checks().state === "pass" ? "pass" : "fail"} />}>
                    <ChecksRing />
                  </If>
                  <WorkText size="xs" color="foreground-muted" style={TABULAR} numberOfLines={1} class="shrink-0">
                    {checks().label}
                  </WorkText>
                </>
              )}
            </If>
            </View>
          </>
        )}
      </If>
      <If when={status().kind === "merged"}>
        <Icon name="git-branch" size={12} color="status-merged" />
        <WorkText size="xs" color="foreground-muted" numberOfLines={1}>
          Merged
        </WorkText>
      </If>
      <If when={status().kind === "draft"}>
        <WorkText size="xs" color="foreground-muted" numberOfLines={1}>
          Draft
        </WorkText>
      </If>
      <If when={status().kind === "closed"}>
        <WorkText size="xs" color="foreground-muted" numberOfLines={1}>
          Closed
        </WorkText>
      </If>
    </View>
  );
}

/** A row body at least this wide (pt) keeps its status beside the title; a narrower one puts it on a line under. */
export const STATUS_BESIDE_MIN = 440;

/**
 * The title part of a link row and its status. The title takes the whole width before the status; a status with words moves to a
 * second line under it where the row is narrower than `STATUS_BESIDE_MIN` (the 240 pt column, the popover, the tab and the phone
 * sheet), so neither is cut to a few letters. A one-word status, or only figures, stays at the right. The width is the row body's own,
 * the same in both layouts, so the choice cannot flip back and forth. Children are the number and title.
 */
export function LinkRowBody(props: { status: LinkRowStatus; stale?: boolean; children: JSX.Element }): JSX.Element {
  const width = signal(0);
  const hasWords = () => props.status.kind === "status" && props.status.words !== null;
  const stacked = () => hasWords() && width() < STATUS_BESIDE_MIN;
  return (
    <View
      class={cx("min-w-0 flex-1", stacked() ? "flex-col gap-[1px] py-[3px]" : "flex-row items-center gap-[8px]")}
      testID="work-link-body"
      onLayout={(event) => width.set(Math.round(event.bounds.size.width))}
    >
      <View class="min-w-0 flex-1 flex-row items-baseline gap-[6px]">{props.children}</View>
      <If when={props.status.kind !== "none"}>
        <LinkRowStatusValue status={props.status} stale={props.stale} stacked={stacked()} room={stacked() ? width() : undefined} />
      </If>
    </View>
  );
}

export interface LinkRowProps {
  link: WorkLink;
  links: readonly WorkLink[];
  /** The parent link's title when nested ("" for a root). */
  parentTitle: string;
  /** The first link's ref (same-repo refs in details shorten against it). */
  rootRef: string;
  state: WorkStateResponse | null;
  open: boolean;
  touch: boolean;
  onToggle: () => void;
  /** Open the item on the Board; none where there is no Board (Trustme): the link is not drawn. */
  onOpenBoard?: (link: WorkLink) => void;
  onOpenUrl: (url: string) => void;
}

export function LinkRow(props: LinkRowProps): JSX.Element {
  const link = () => props.link;
  const touch = () => props.touch;
  const nested = () => Boolean(link().parent);
  const live = () => props.state?.links[link().ref];
  const status = () => linkStatus(link(), props.links, props.state?.links ?? {});
  const title = () => (nested() && props.parentTitle ? trimSharedPrefix(props.parentTitle, link().title) : link().title);
  const url = () => live()?.url;
  const rowClass = () =>
    cx(
      "flex-row items-center gap-[8px] rounded-(--radius-legacy-7) pr-[8px]",
      nested() ? (touch() ? "pl-[34px]" : "pl-[30px]") : "pl-[8px]",
      touch() ? "min-h-[44px]" : "min-h-[28px]",
      props.open ? "bg-interaction-highlight" : "hover:bg-interaction-highlight active:bg-interaction-highlight",
    );
  // The unfolded block's actions, without unfolding: a right-click, or a held finger on touch (docs/menus.md).
  const actions = (
    <>
      <If when={props.onOpenBoard}>
        {(open) => <MenuItem label="Open on the Board" icon="square-kanban" testID="work-link-menu-board" onSelect={() => open()(link())} />}
      </If>
      <If when={url()}>
        {(value) => <MenuItem label="Open on GitHub" icon="external-link" testID="work-link-menu-github" onSelect={() => props.onOpenUrl(value())} />}
      </If>
    </>
  );
  return (
    <View class="flex-col">
      <ContextMenu
        items={actions}
        disabled={!props.onOpenBoard && !url()}
        sheetTitle={`${refNumber(link().ref)} ${link().title}`}
        testID={`work-link-menu-${link().ref}`}
      >
        <Pressable
          class={rowClass()}
          focusRing="inside"
          accessibilityLabel={[`${refNumber(link().ref)} ${link().title}`, statusText(status())].filter(Boolean).join(", ")}
          testID={`work-link-${link().ref}`}
          tooltip={touch() ? undefined : <WorkTooltip label={title()} size="sm" testID={`work-link-tip-${link().ref}`} />}
          onPress={() => props.onToggle()}
        >
          <View class="w-[14px] shrink-0 items-center justify-center">
            <Icon name={kindGlyph(link().kind)} size={14} color="foreground-muted" />
          </View>
          <LinkRowBody status={status()} stale={live()?.stale === true}>
            <WorkText size="sm" color="foreground-muted" style={TABULAR} numberOfLines={1} testID={`work-link-number-${link().ref}`}>
              {refNumber(link().ref)}
            </WorkText>
            <WorkText size="sm" color="foreground-unselected" numberOfLines={1} class="min-w-0 flex-1" testID={`work-link-title-${link().ref}`}>
              {title()}
            </WorkText>
          </LinkRowBody>
        </Pressable>
      </ContextMenu>
      <If when={props.open}>
        <LinkDetails
          link={link()}
          live={live()}
          rootRef={props.rootRef}
          state={props.state}
          touch={touch()}
          onOpenBoard={props.onOpenBoard}
          onOpenUrl={props.onOpenUrl}
        />
      </If>
    </View>
  );
}

/**
 * One key/value line of the unfolded block, 21 pt with its one-line text centred, plus the points the card's xs is over the
 * Mac's default 12.5 (`DETAIL_ROW_XS`) so a larger card keeps the same inset around its line. A value of two lines (the Watching row on
 * the desktop card) keeps a 3 pt inset top and bottom, so the key stays on its first line where a one-line row's text sits,
 * and the row grows by one line.
 */
function DetailRow(props: { label: string; lines?: number; testID?: string; children?: JSX.Element }): JSX.Element {
  const wrap = (props.lines ?? 1) > 1;
  const height = 21 + Math.max(0, workFontSizes().xs - DETAIL_ROW_XS);
  return (
    <View
      class={cx("flex-row gap-[10px]", wrap ? "items-start py-[3px]" : "items-center")}
      style={wrap ? { minHeight: height } : { height }}
      testID={props.testID}
    >
      <WorkText size="xs" color="foreground-muted" numberOfLines={1} class="w-[56px] shrink-0" testID={props.testID && props.testID + "-key"}>
        {props.label}
      </WorkText>
      <View class="min-w-0 flex-1 flex-row items-center gap-[5px]">{props.children}</View>
    </View>
  );
}

function DetailValue(props: { text: string; lines?: number; testID?: string }): JSX.Element {
  return (
    <WorkText size="xs" color="foreground-secondary" numberOfLines={props.lines ?? 1} class="min-w-0 flex-1" testID={props.testID}>
      {props.text}
    </WorkText>
  );
}

const UNDERLINE = { textDecorationLine: "underline" as const, textUnderlineOffset: 3 };

function LinkDetails(props: {
  link: WorkLink;
  live: WorkStateResponse["links"][string] | undefined;
  rootRef: string;
  state: WorkStateResponse | null;
  touch: boolean;
  onOpenBoard?: (link: WorkLink) => void;
  onOpenUrl: (url: string) => void;
}): JSX.Element {
  const live = () => props.live;
  const failed = () => {
    const checks = live()?.checks;
    if (checks?.state !== "fail" || !checks.failed || checks.failed.length === 0) return undefined;
    const more = failingCount(checks) - checks.failed.length;
    return more > 0 ? `${checks.failed.join(", ")} +${more}` : checks.failed.join(", ");
  };
  const checks = () => {
    const value = live()?.checks;
    const label = checksLabel(value);
    if (!value || !label) return undefined;
    const failing = failingCount(value);
    return { state: value.state, text: failing > 0 ? `${label} · ${failing} failing` : value.state === "pending" ? `${label} · running` : label };
  };
  const project = () => live()?.project;
  const watchLines = () => (props.touch ? 1 : 2);
  const base = () => {
    const value = live()?.base;
    return value ? shortRef(value, props.link.ref) : undefined;
  };
  return (
    <View
      class={cx("flex-col border-l border-border-accent", props.touch ? "ml-[34px]" : "ml-[30px]")}
      style={{ marginBottom: 6, paddingTop: 4, paddingBottom: 4, paddingLeft: 10 }}
      testID={`work-link-details-${props.link.ref}`}
    >
      <If when={project()}>
        {(value) => (
          <>
            <DetailRow label="Status" testID={`work-link-row-status-${props.link.ref}`}>
              <DetailValue text={value().status} testID={`work-link-project-${props.link.ref}`} />
            </DetailRow>
            <If when={value().title}>
              {(title) => (
                <DetailRow label="Project">
                  <DetailValue text={title()} />
                </DetailRow>
              )}
            </If>
          </>
        )}
      </If>
      <If when={checks()}>
        {(value) => (
          <DetailRow label="Checks" testID={`work-link-row-checks-${props.link.ref}`}>
            <If when={value().state === "pending"} else={<ChecksDot state={value().state === "pass" ? "pass" : "fail"} />}>
              <ChecksRing />
            </If>
            <DetailValue text={value().text} />
          </DetailRow>
        )}
      </If>
      <If when={failed()}>
        {(names) => (
          <DetailRow label="Failed" lines={2}>
            <DetailValue text={names()} lines={2} />
          </DetailRow>
        )}
      </If>
      <If when={live()?.review}>
        {(review) => (
          <DetailRow label="Review">
            <DetailValue text={REVIEW_LABEL[review()]} />
          </DetailRow>
        )}
      </If>
      <If when={live()?.merge}>
        {(merge) => (
          <DetailRow label="Merge">
            <DetailValue text={MERGE_LABEL[merge()]} />
          </DetailRow>
        )}
      </If>
      <If when={live()?.head}>
        {(value) => (
          <DetailRow label="Branch">
            <DetailValue text={value()} />
          </DetailRow>
        )}
      </If>
      <If when={base()}>
        {(value) => (
          <DetailRow label="Base">
            <DetailValue text={value()} />
          </DetailRow>
        )}
      </If>
      <DetailRow label="Linked" testID={`work-link-row-linked-${props.link.ref}`}>
        <DetailValue text={linkedLabel(props.link)} />
      </DetailRow>
      <If when={watchLabel(props.link.watch)}>
        {(value) => (
          <DetailRow label="Watching" lines={watchLines()} testID={`work-link-row-watching-${props.link.ref}`}>
            <DetailValue text={value()} lines={watchLines()} testID={`work-link-watching-${props.link.ref}`} />
          </DetailRow>
        )}
      </If>
      <View class="mt-[4px] flex-row flex-wrap items-center gap-x-[14px] gap-y-[4px]">
        <If when={props.onOpenBoard}>
          {(open) => (
            <Pressable focusRing="inside" hitSlop={actionHitSlop(props.touch ? "touch" : "pointer")} accessibilityLabel="Open on the Board" testID="work-link-board" onPress={() => open()(props.link)}>
              <WorkText size="xs" color="foreground-secondary" style={UNDERLINE}>
                Open on the Board
              </WorkText>
            </Pressable>
          )}
        </If>
        <If when={live()?.url}>
          {(url) => (
            <Pressable focusRing="inside" hitSlop={actionHitSlop(props.touch ? "touch" : "pointer")} accessibilityLabel="Open on GitHub" testID="work-link-github" onPress={() => props.onOpenUrl(url())}>
              <View class="flex-row items-center gap-[4px]">
                <WorkText size="xs" color="foreground-secondary" style={UNDERLINE}>
                  GitHub
                </WorkText>
                <Icon name="external-link" size={10} color="foreground-secondary" />
              </View>
            </Pressable>
          )}
        </If>
      </View>
    </View>
  );
}
