import { createMotion, Easing, type JSX, View } from "nsh";
import { touchPrimaryPointer } from "../../app/platform/form-factor";
import { Icon, type IconName } from "../icons/Icon";
import { fontSizes } from "../appearance/store";
import { indicatorPhase, indicatorSteps, MOTION, playOnSharedClock } from "../motion";
import { type ColorToken, UiText } from "../text";
import { cx } from "./shared";

/** Session buckets, in roll-up order (design.md §11). */
export type StatusBucket =
  | "needs_input"
  | "failed"
  | "usage_limited"
  | "running"
  | "waiting"
  | "attention"
  | "idle"
  | "done"
  | "unknown";

export const STATUS_BUCKET_ORDER: readonly StatusBucket[] = [
  "needs_input",
  "failed",
  "usage_limited",
  "running",
  "waiting",
  "attention",
  "idle",
  "done",
  "unknown",
];

export type StatusBadgeVariant = "success" | "warning" | "error" | "muted" | "idle" | "running" | "waiting";

export interface StatusPresentation {
  label: string;
  badge: StatusBadgeVariant;
  glyph: IconName;
  glyphColor: ColorToken;
  /** The sidebar dot's color, or null for none (`getStatusDotColor`). */
  dot: ColorToken | null;
}

/** Labels, badge variants, glyphs and dots per bucket (workspace-status/badge.tsx, status-dot-color.ts). */
export const STATUS_PRESENTATION: Record<StatusBucket, StatusPresentation> = {
  needs_input: { label: "Needs input", badge: "warning", glyph: "circle-alert", glyphColor: "status-dot-warning", dot: "status-dot-warning" },
  running: { label: "Working", badge: "running", glyph: "circle-dot", glyphColor: "status-dot-running", dot: "status-dot-running" },
  waiting: { label: "Waiting", badge: "waiting", glyph: "circle-dot", glyphColor: "status-dot-waiting", dot: null },
  usage_limited: { label: "Usage limited", badge: "warning", glyph: "circle-alert", glyphColor: "status-dot-warning", dot: "status-dot-warning" },
  failed: { label: "Failed", badge: "error", glyph: "circle-x", glyphColor: "status-dot-danger", dot: "status-dot-danger" },
  attention: { label: "Ready to review", badge: "success", glyph: "circle-check", glyphColor: "status-dot-success", dot: "status-dot-success" },
  idle: { label: "Idle", badge: "idle", glyph: "circle-minus", glyphColor: "status-idle", dot: null },
  done: { label: "Done", badge: "muted", glyph: "circle-check", glyphColor: "foreground-muted", dot: null },
  unknown: { label: "Unknown", badge: "muted", glyph: "circle-question-mark", glyphColor: "foreground-muted", dot: null },
};

/** Status indicator geometry (status-indicator-geometry.ts, status-ring/geometry.ts). */
export const STATUS_GEOMETRY = {
  filledDot: 6,
  dot: 8,
  alert: 12,
  ringGap: 1.5,
  ringStroke: 1.5,
  ring: 6 + (1.5 + 1.5) * 2,
  haloInset: 1,
  ringFrame: 6 + (1.5 + 1.5) * 2 + 2,
  trackOpacity: 0.3,
  headOpacity: 0.9,
} as const;

/** Surfaces a status mark can knock out (`SurfaceBackdrop`). */
export type StatusBackdrop =
  | "surface0"
  | "surface1"
  | "surface2"
  | "surface-sidebar"
  | "surface-sidebar-hover"
  | "surface-sidebar-selected";

/** A filled status circle, 6 pt by default (`STATUS_INDICATOR_FILLED_DOT_SIZE`). */
export function StatusDot(props: { color: ColorToken; size?: number; class?: string }) {
  const size = () => props.size ?? STATUS_GEOMETRY.filledDot;
  return (
    <View
      class={cx(`rounded-full bg-${props.color}`, props.class)}
      style={{ width: size(), height: size() }}
      accessibilityElementsHidden
    />
  );
}

/** status-ring/geometry.ts `STATUS_RING_STEPS`: the quarter takes 27 positions per 900 ms turn. */
const STATUS_RING_STEPS = indicatorSteps(MOTION.statusRingPeriod);

/**
 * The running indicator (status-ring): a 6 pt dot inside a 1.5 pt ring at 0.3 opacity, with a 90°
 * head at 0.9 turning once per 900 ms in 27 steps (thirty a second, status-ring/geometry.ts); the frame
 * (14 pt) fills with `backdrop` to knock out art below. Each ring starts on the step the shared clock is on
 * and turns with every other indicator (`playOnSharedClock`), so rings mounted apart turn together.
 */
export function StatusRing(props: { backdrop?: StatusBackdrop; color?: ColorToken }) {
  const color = () => props.color ?? "status-dot-running";
  const g = STATUS_GEOMETRY;
  const turn = createMotion();
  const { step, remainingMs } = indicatorPhase(Date.now(), MOTION.statusRingPeriod, STATUS_RING_STEPS);
  const angle = (at: number) => (at / STATUS_RING_STEPS) * 360;
  playOnSharedClock(turn, remainingMs, { rotate: [angle(step), angle(step)] }, {
    keyframes: { rotate: [angle(step + 1), angle(step + 1) + 360] },
    duration: MOTION.statusRingPeriod,
    easing: Easing.steps(STATUS_RING_STEPS),
    frameRate: 30,
  });
  return (
    <View
      class={cx("items-center justify-center rounded-full", props.backdrop && `bg-${props.backdrop}`)}
      style={{ width: g.ringFrame, height: g.ringFrame }}
      accessibilityElementsHidden
    >
      <View
        class={`absolute rounded-full border-${color()}`}
        style={{ width: g.ring, height: g.ring, borderWidth: g.ringStroke, opacity: g.trackOpacity }}
      />
      <View
        style={{
          position: "absolute",
          width: g.ring,
          height: g.ring,
          transform: turn.transform,
        }}
      >
        <View
          class={`rounded-full border-transparent border-t-${color()}`}
          style={{ width: g.ring, height: g.ring, borderWidth: g.ringStroke, opacity: g.headOpacity }}
        />
      </View>
      <View class={`rounded-full bg-${color()}`} style={{ width: g.filledDot, height: g.filledDot }} />
    </View>
  );
}

/** A bucket's sidebar mark: the running ring, a colored dot, or nothing. */
export function StatusIndicator(props: { bucket: StatusBucket; backdrop?: StatusBackdrop }) {
  return (
    <If when={props.bucket === "running"} else={<If when={STATUS_PRESENTATION[props.bucket].dot}>{(dot) => <StatusDot color={dot()} />}</If>}>
      <StatusRing backdrop={props.backdrop} />
    </If>
  );
}

/** status-icon.tsx: the buckets that mark a glyph with a dot (running has the ring, needs input the alert). */
const ICON_DOT_BUCKETS: ReadonlySet<StatusBucket> = new Set(["failed", "usage_limited", "attention"]);
/** status-icon.tsx `DEFAULT_STATUS_DOT_OFFSET`, `STATUS_ALERT_OFFSET` and the ring's (`getStatusRingOffset`). */
const ICON_DOT_OFFSET = -2;
const ICON_ALERT_OFFSET = -3;
const ICON_RING_OFFSET = ICON_DOT_OFFSET - (STATUS_GEOMETRY.ringFrame - STATUS_GEOMETRY.dot) / 2;
/** CircleAlert's own fill: its circle (r 10 of 24) at the alert's size, under the stroke. */
const ICON_ALERT_FILL = (STATUS_GEOMETRY.alert * 20) / 24;

/**
 * StatusIcon (components/status-icon.tsx): a 14 pt glyph, centred, with its activity's mark past its bottom-right
 * corner: the running ring (`StatusRing`, 5 pt out, its frame knocked out of `backdrop`), an 8 pt dot 2 pt out
 * with a 1 pt `backdrop` border (failed, usage limited, attention), or the 12 pt needs-input alert 3 pt out
 * (CircleAlert filled with the needs-input color and stroked `surface0`). Other buckets, and null, draw the glyph
 * alone. `testID` names the frame; the mark is `<testID>-mark`.
 */
export function StatusIcon(props: { bucket: StatusBucket | null; backdrop: StatusBackdrop; testID?: string; children: JSX.Element }) {
  const mark = () => (props.testID ? `${props.testID}-mark` : undefined);
  const dot = () => (props.bucket && ICON_DOT_BUCKETS.has(props.bucket) ? STATUS_PRESENTATION[props.bucket].dot : null);
  return (
    <View class="relative size-3.5 shrink-0 items-center justify-center" testID={props.testID}>
      {props.children}
      <If when={props.bucket === "running"}>
        <View
          class="absolute"
          style={{ right: ICON_RING_OFFSET, bottom: ICON_RING_OFFSET }}
          role="progressbar"
          accessibilityLabel="Agent running"
          testID={mark()}
        >
          <StatusRing backdrop={props.backdrop} />
        </View>
      </If>
      <If when={dot()}>
        {(color) => (
          <View
            class={`absolute rounded-full border bg-${color()} border-${props.backdrop}`}
            style={{ right: ICON_DOT_OFFSET, bottom: ICON_DOT_OFFSET, width: STATUS_GEOMETRY.dot, height: STATUS_GEOMETRY.dot }}
            testID={mark()}
          />
        )}
      </If>
      <If when={props.bucket === "needs_input"}>
        <View
          class="absolute items-center justify-center"
          style={{ right: ICON_ALERT_OFFSET, bottom: ICON_ALERT_OFFSET, width: STATUS_GEOMETRY.alert, height: STATUS_GEOMETRY.alert }}
          testID={mark() ?? "status-needs-input"}
        >
          <View class="absolute rounded-full bg-status-dot-warning" style={{ width: ICON_ALERT_FILL, height: ICON_ALERT_FILL }} />
          <Icon name="circle-alert" size={STATUS_GEOMETRY.alert} color="surface0" />
        </View>
      </If>
    </View>
  );
}

/** A bucket's glyph (`circle-alert`, `circle-dot`, …) in its color. */
export function StatusGlyph(props: { bucket: StatusBucket; size?: number }) {
  return (
    <Icon
      name={STATUS_PRESENTATION[props.bucket].glyph}
      color={STATUS_PRESENTATION[props.bucket].glyphColor}
      size={props.size ?? 14}
    />
  );
}

const PILL_FILL: Record<StatusBadgeVariant, string> = {
  muted: "bg-status-pill-muted-tint",
  success: "bg-status-pill-success-tint",
  warning: "bg-status-pill-warning-tint",
  error: "bg-status-pill-danger-tint",
  running: "bg-status-pill-running-tint",
  waiting: "bg-status-pill-waiting-tint",
  idle: "bg-status-pill-idle-tint",
};

const PILL_TEXT: Record<StatusBadgeVariant, ColorToken> = {
  muted: "foreground-secondary",
  success: "status-pill-success",
  warning: "status-pill-warning",
  error: "status-pill-danger",
  running: "status-pill-running",
  waiting: "status-pill-waiting",
  idle: "status-pill-idle",
};

/**
 * The line box Chrome gives `size` px of the UI face when the style sets no lineHeight (`normal`): the face's
 * ascent and descent, each rounded (SF Pro Text's 1950 and 494 per 2048 em). NSH's natural line is a point taller
 * at some sizes.
 */
function webNormalLineHeight(size: number): number {
  return Math.round((size * 1950) / 2048) + Math.round((size * 494) / 2048);
}

/**
 * Status pill (Ink & Signal, the mockup's `.pill`): fully round, no outline, the variant's tint as fill and its color on
 * a medium `xs` label whose line is the web's `normal`, scaled with the label: on a pointer 18/11 tall
 * with 5/12 across (taken back from b9's 7/11 so the 12 pt label's pill stays b9's width), on touch 1.8 tall
 * and 0.78 across. The height stays the 18/11 scale: the 12 pt label's line needs it.
 */
export function StatusBadge(props: { label: string; variant?: StatusBadgeVariant; class?: string }) {
  const variant = () => props.variant ?? "muted";
  const labelSize = () => fontSizes().xs;
  const box = () => {
    const size = labelSize();
    return touchPrimaryPointer
      ? { height: Math.round(size * 1.8), paddingHorizontal: size * 0.78 }
      // The pointer pill's padding is taken back from the 7/11 of b9: at the floored 12 pt label that
      // would widen the pill past b9's, crowding the sidebar row's meta line. 5 a side at 12.
      : { height: Math.round((size * 18) / 11), paddingHorizontal: (size * 5) / 12 };
  };
  return (
    <View class={cx("flex-row items-center self-start rounded-full", PILL_FILL[variant()], props.class)} style={box()}>
      <UiText
        control
        size="xs"
        weight="medium"
        color={PILL_TEXT[variant()]}
        numberOfLines={1}
        style={{ lineHeight: webNormalLineHeight(labelSize()) }}
      >
        {props.label}
      </UiText>
    </View>
  );
}