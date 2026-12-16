import { Canvas, createMotion, Easing, token, View } from "nsh";
import { indicatorPhase, MOTION, playOnSharedClock, whileIndicatorShown } from "../motion";
import { circleRadius } from "../design/radius";
import type { ColorToken } from "../text";

export interface SpinnerProps {
  /** `small` 20 (default), `large` 36, or points (RN-web `ActivityIndicator` sizes). */
  size?: "small" | "large" | number;
  /** Color token (default `foreground`). */
  color?: ColorToken;
  accessibilityLabel?: string;
}

/**
 * A spinner: a 32-unit circle, r 14, stroke 4, a 0.2-opacity track and an arc of
 * `dasharray 80 / dashoffset 60`, one turn per 750 ms.
 */
export function Spinner(props: SpinnerProps) {
  const px = () => (typeof props.size === "number" ? props.size : props.size === "large" ? 36 : 20);
  return (
    <View
      role="progressbar"
      accessibilityLabel={props.accessibilityLabel ?? "Loading"}
      style={{
        width: px(),
        height: px(),
        animationName: "spin",
        animationDuration: MOTION.spinnerPeriod,
        animationTimingFunction: "linear",
      }}
    >
      <Canvas
        style={{ width: px(), height: px() }}
        draw={(cx, { width }) => {
          const color = token(props.color ?? "foreground");
          const scale = width / 32;
          const r = 14 * scale;
          const c = width / 2;
          cx.lineWidth = 4 * scale;
          cx.strokeStyle = color;
          cx.globalAlpha = 0.2;
          cx.beginPath();
          cx.arc(c, c, r, 0, Math.PI * 2);
          cx.stroke();
          // The SVG circle starts at 3 o'clock and runs clockwise; dasharray 80 (dash 80, gap 80) shifted by
          // dashoffset 60 leaves one dash of 20 units at its start: an arc of 20 / 2π·14 of the circle.
          cx.globalAlpha = 1;
          cx.beginPath();
          cx.arc(c, c, r, 0, (20 / (2 * Math.PI * 14)) * Math.PI * 2);
          cx.stroke();
        }}
      />
    </View>
  );
}

const DEFAULT_COLOR: ColorToken = "foreground";
const fillClass = (color: ColorToken | undefined) => `bg-${color ?? DEFAULT_COLOR}`;

const SYNCED_LOADER_OPACITY_STATES = [
  [1, 0, 0.78, 0, 0.56, 0.34],
  [0.78, 1, 0.56, 0, 0.34, 0],
  [0.56, 0.78, 0.34, 1, 0, 0],
  [0.34, 0.56, 0, 0.78, 0, 1],
  [0, 0.34, 0, 0.56, 1, 0.78],
  [0, 0, 1, 0.34, 0.78, 0.56],
] as const;

const LOADER_STEPS = MOTION.syncedLoaderSteps;
/** Dot `dot`'s opacity at `step`. */
const dotOpacity = (step: number, dot: number): number => SYNCED_LOADER_OPACITY_STATES[step % LOADER_STEPS]?.[dot] ?? 0;

/**
 * One dot's blinking: each of the six opacities held for its step,
 * jumping to the next (`step-end`), natively, on the clock every indicator shares: a frame when a step
 * turns over and nothing in between.
 */
function blinkingDot(dot: number) {
  const blink = createMotion();
  whileIndicatorShown(() => {
    const { step, remainingMs } = indicatorPhase(Date.now(), MOTION.syncedLoaderPeriod, LOADER_STEPS);
    const first = step + 1;
    return playOnSharedClock(blink, remainingMs, { opacity: [dotOpacity(step, dot), dotOpacity(step, dot)] }, {
      keyframes: { opacity: [...Array.from({ length: LOADER_STEPS }, (_, k) => dotOpacity(first + k, dot)), dotOpacity(first, dot)] },
      duration: MOTION.syncedLoaderPeriod,
      easing: Easing.steps(1, "end"),
      frameRate: 30,
    });
  });
  return blink.opacity;
}

/**
 * Six dots in a 2×3 grid stepping through the shared opacity table, 950 ms per cycle (synced-loader/): the
 * grid fills `size` on its long axis (the dot is what the two gaps leave, not floored).
 */
export function SyncedLoader(props: { size?: number; color?: ColorToken }) {
  const dotClass = () => fillClass(props.color);
  const opacities = [0, 1, 2, 3, 4, 5].map(blinkingDot);
  const size = () => props.size ?? 10;
  const gap = () => Math.max(1, Math.round(size() * 0.12));
  const dot = () => Math.max(2, (size() - gap() * 2) / 3);
  return (
    <View role="progressbar" accessibilityLabel="Loading" style={{ width: size(), height: size(), alignItems: "center", justifyContent: "center" }}>
      <View style={{ width: dot() * 2 + gap(), height: dot() * 3 + gap() * 2 }}>
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <View
            class={dotClass()}
            style={{
              position: "absolute",
              width: dot(),
              height: dot(),
              borderRadius: circleRadius(dot()),
              left: (i % 2) * (dot() + gap()),
              top: Math.floor(i / 2) * (dot() + gap()),
              opacity: opacities[i],
            }}
          />
        ))}
      </View>
    </View>
  );
}