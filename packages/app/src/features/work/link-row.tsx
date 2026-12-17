// A Links row (issue or pull request, nested ones indented and dropping their parent's shared title
// prefix) and its unfoldable details block: failed check, review, merge, base, linked-by, watching, and the
// "Show in chat" / "GitHub" actions. The unfold state is kept per session (card-state.ts) and passed in by WorkCard.
//   Contract: ~/.local/state/hoorse/work-card/INTERFACES.md §9.3
import { createMotion, Easing, reduceMotion, View, type JSX } from "nsh";
import {
  MERGE_LABEL,
  REVIEW_LABEL,
  shortRef,
  trimSharedPrefix,
  type WorkLink,
  type WorkStateResponse,
} from "@hoorse/protocol/work";
import { Icon, Pressable, cx, workFontSizes } from "../../ui";
import { WorkText, WorkTooltip } from "./text";
import { indicatorPhase, indicatorSteps, MOTION, playOnSharedClock } from "../../ui/motion";
import { linkStatus, linkedLabel, watchLabel, type LinkRowStatus, type StatusPart } from "./format";
import { actionHitSlop } from "./press";

const TABULAR = { fontVariant: ["tabular-nums" as const] };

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
function ChecksDot(props: { state: "pass" | "fail" }) {
  return <View class={cx("size-[6px] shrink-0 rounded-(--radius-round)", props.state === "pass" ? "bg-status-dot-success" : "bg-status-dot-danger")} />;
}

const RING_STEPS = indicatorSteps(MOTION.statusRingPeriod);
const RING_SIZE = 9;
const RING_STROKE = 1.5;

/** The pending checks spinner: a 9 pt ring, 1.5 pt stroke, cyan head turning once per 900 ms in 27 steps; static with Reduce Motion. */
function ChecksRing() {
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

/** The right-hand status of a link row: checks ring/dot + label, an issue's merged/total, or a state word. */
export function LinkRowStatusValue(props: { status: LinkRowStatus; stale?: boolean }): JSX.Element {
  const status = () => props.status;
  const checks = (): Extract<StatusPart, { kind: "checks" }> | null => (status().kind === "checks" ? (status() as Extract<StatusPart, { kind: "checks" }>) : null);
  const count = (): number | null => (status().kind === "count" ? (status() as Extract<LinkRowStatus, { kind: "count" }>).total : null);
  return (
    <View class={cx("shrink-0 flex-row items-center gap-[4px]", props.stale && "opacity-60")} testID="work-link-status">
      <If when={checks()}>
        {(value) => (
          <>
            <If when={value().state === "pending"} else={<ChecksDot state={value().state === "pass" ? "pass" : "fail"} />}>
              <ChecksRing />
            </If>
            <WorkText size="xs" color="foreground-muted" style={TABULAR} numberOfLines={1}>
              {value().label}
            </WorkText>
          </>
        )}
      </If>
      <If when={count()}>
        {(total) => (
          <WorkText size="xs" color="foreground-muted" style={TABULAR} numberOfLines={1}>
            {`${(status() as Extract<LinkRowStatus, { kind: "count" }>).merged}/${total()}`}
          </WorkText>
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
  onShowInChat: (link: WorkLink) => void;
  onOpenUrl: (url: string) => void;
}

export function LinkRow(props: LinkRowProps): JSX.Element {
  const link = () => props.link;
  const touch = () => props.touch;
  const nested = () => Boolean(link().parent);
  const live = () => props.state?.links[link().ref];
  const status = () => linkStatus(link(), props.links, props.state?.links ?? {});
  const title = () => (nested() && props.parentTitle ? trimSharedPrefix(props.parentTitle, link().title) : link().title);
  const rowClass = () =>
    cx(
      "flex-row items-center gap-[8px] rounded-(--radius-legacy-7) pr-[8px]",
      nested() ? (touch() ? "pl-[34px]" : "pl-[30px]") : "pl-[8px]",
      touch() ? "min-h-[44px]" : "min-h-[28px]",
      props.open ? "bg-interaction-highlight" : "hover:bg-interaction-highlight active:bg-interaction-highlight",
    );
  return (
    <View class="flex-col">
      <Pressable
        class={rowClass()}
        focusRing="inside"
        accessibilityLabel={`${refNumber(link().ref)} ${link().title}`}
        testID={`work-link-${link().ref}`}
        tooltip={touch() ? undefined : <WorkTooltip label={title()} size="sm" testID={`work-link-tip-${link().ref}`} />}
        onPress={() => props.onToggle()}
      >
        <View class="w-[14px] shrink-0 items-center justify-center">
          <Icon name={kindGlyph(link().kind)} size={14} color="foreground-muted" />
        </View>
        <View class="min-w-0 flex-1 flex-row items-baseline gap-[6px]">
          <WorkText size="sm" color="foreground-muted" style={TABULAR} numberOfLines={1} testID={`work-link-number-${link().ref}`}>
            {refNumber(link().ref)}
          </WorkText>
          <WorkText size="sm" color="foreground-unselected" numberOfLines={1} class="min-w-0 flex-1" testID={`work-link-title-${link().ref}`}>
            {title()}
          </WorkText>
        </View>
        <If when={status().kind !== "none"}>
          <LinkRowStatusValue status={status()} stale={live()?.stale === true} />
        </If>
      </Pressable>
      <If when={props.open}>
        <LinkDetails
          link={link()}
          live={live()}
          rootRef={props.rootRef}
          state={props.state}
          touch={touch()}
          onShowInChat={props.onShowInChat}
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
  onShowInChat: (link: WorkLink) => void;
  onOpenUrl: (url: string) => void;
}): JSX.Element {
  const live = () => props.live;
  const failed = () => {
    const checks = live()?.checks;
    return checks?.state === "fail" && checks.failed && checks.failed.length > 0 ? checks.failed[0] : undefined;
  };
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
      <If when={failed()}>
        {(name) => (
          <DetailRow label="Failed">
            <ChecksDot state="fail" />
            <DetailValue text={name()} />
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
      <View class="mt-[4px] flex-row items-center gap-[14px]">
        <If when={props.link.messageID}>
          <Pressable focusRing="inside" hitSlop={actionHitSlop(props.touch ? "touch" : "pointer")} accessibilityLabel="Show in chat" testID="work-link-show-in-chat" onPress={() => props.onShowInChat(props.link)}>
            <WorkText size="xs" color="foreground-secondary" style={UNDERLINE}>
              Show in chat
            </WorkText>
          </Pressable>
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
