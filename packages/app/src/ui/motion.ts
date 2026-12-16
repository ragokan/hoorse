// Motion values (design.md §10), in milliseconds. Use them in styles
// (`transitionDuration: MOTION.menuOpen`) or as arbitrary classes (`duration-150`).
import { Easing, effect, lifecycle, type Motion, type MotionSpec, untracked } from "nsh";

/**
 * How a popup comes and goes: floating surfaces move three ways on desktop:
 * - `"menu"`: opacity 0 → 1 and scale 0.97 → 1 over 150 ms, linear, then gone at once on close.
 *   `Menu`, `ContextMenu`, and the `Popover`s that are menus: Usage's options, the composer's track panels, the
 *   turn stats' pressed card.
 * - `"fade"`: opacity over 80 ms, in and out, CSS's `ease`. `HoverCard`, `TooltipContent`.
 * - `"none"`: unseen until placed, then shown at once, gone at once. Every Combobox: `ComboboxPopover` and
 *   `Select`, the composer's model, thinking, mode and speed pickers, the host and project pickers, Settings'
 *   defaults.
 */
export type PopupAnimation = "menu" | "fade" | "none";

export const MOTION = {
  /** Running status ring: one turn in `indicatorSteps(900)` (27) steps, on the shared clock. */
  statusRingPeriod: 900,
  /** Synced loader: one cycle of 6 held steps, on the shared clock. */
  syncedLoaderPeriod: 950,
  syncedLoaderSteps: 6,
  /** RN-web ActivityIndicator: one turn, linear (`LoadingSpinner`). */
  spinnerPeriod: 750,
  /** Menu popup: opacity 0 → 1 and scale 0.97 → 1, linear; close reverses. */
  menuOpen: 150,
  menuOpenScale: 0.97,
  /** Submenu: opens after hovering this long, closes after this grace. */
  submenuOpenDelay: 90,
  submenuCloseGrace: 260,
  /** Tooltip fade in/out (tooltip.tsx `FadeIn.duration(80)`). */
  tooltipFade: 80,
  /** Hover card: close grace. */
  hoverCardCloseGrace: 100,
  /** Hover card fade in/out (`FadeIn.duration(80)`, `FadeOut.duration(80)`). */
  hoverCardFade: 80,
  /** Command Center: opacity 0 → 1 with `EASE_OUT_CUBIC`. */
  commandCenterOpen: 250,
  /** Dialog card: translateY -4 → 0, ease-out; overlay opacity on close, `ease`. */
  dialogOpen: 160,
  dialogOffsetY: -4,
  /** Switch thumb and track, ease-in-out. */
  switchToggle: 180,
  /** Composer border color, ease-in-out. */
  composerBorder: 200,
  /** Review comment surface background, ease-in-out. */
  reviewSurface: 120,
  /** Chat outline rail: width, height, background, ease-out. */
  chatOutlineRail: 140,
  /** File drop backdrop opacity. */
  fileDropBackdrop: 150,
  /** Sidebar skeleton pulse: up, then down, looping. */
  skeletonPulseHalf: 1000,
  /** Startup splash shimmer, linear. */
  splashShimmer: 1800,
  /** Streaming text reveal horizon / max step. */
  textRevealHorizon: 150,
  textRevealMaxStep: 250,
  /** Delays. */
  shortcutBadgeDelay: 150,
  chatOutlineHoverIntent: 150,
  sidebarResizeHighlightDelay: 100,
  rowDragArm: 180,
  longPressMenu: 450,
  /** Timeouts. */
  toast: 2200,
  codeCopied: 1500,
} as const;

/** Curves (CSS timing functions NSH accepts in `transitionTimingFunction`). */
export const EASING = {
  linear: "linear",
  ease: "ease",
  easeOut: "ease-out",
  easeInOut: "ease-in-out",
  /** `Easing.inOut(Easing.ease)` (Reanimated): the switch. */
  switch: "cubic-bezier(0.42, 0, 0.58, 1)",
  /** Command Center (`cubic-bezier(0.215, 0.61, 0.355, 1)`). */
  easeOutCubic: "cubic-bezier(0.215, 0.61, 0.355, 1)",
} as const;

/** `max(1, min(2.3, 1.25 + chars × 0.008 − (chars ≤ 12 ? 0.25 : 0)))` s: the tool-call shimmer duration. */
export function shimmerDurationMs(chars: number): number {
  const seconds = Math.max(1, Math.min(2.3, 1.25 + chars * 0.008 - (chars <= 12 ? 0.25 : 0)));
  return Math.round(seconds * 1000);
}

/**
 * The shimmer band's track along a row, from one band before the label to the end of its secondary label (the label's, until
 * that is measured), and the band's width. Read as the labels grow, it moves the band's ends, never the sweep.
 */
export function shimmerTrack(label: { x: number; width: number }, secondary: { x: number; width: number } | null): { from: number; length: number; band: number } {
  const end = secondary ? secondary.x + secondary.width : label.x + label.width;
  const band = Math.max(42, Math.min(120, Math.max(1, end - label.x) * 0.22));
  return { from: label.x - band, length: end - label.x + band, band };
}

/** Every stepped indicator holds each position a thirtieth of a second. */
export const INDICATOR_STEP_MS = 1000 / 30;

/** The whole number of indicator steps closest to `periodMs`, never fewer than one. */
export function indicatorSteps(periodMs: number): number {
  return Math.max(1, Math.round(periodMs / INDICATOR_STEP_MS));
}

/**
 * Where a looping indicator of `steps` positions per `periodMs` is on the clock every indicator shares
 * (`Date.now()` from the epoch: indicator-motion's `phase: "shared"`): the step it shows, and how long
 * until the next one (at least 1 ms).
 */
export function indicatorPhase(nowMs: number, periodMs: number, steps: number): { step: number; remainingMs: number } {
  const elapsed = nowMs % periodMs;
  const step = Math.floor((elapsed * steps) / periodMs);
  return { step, remainingMs: Math.max(1, ((step + 1) * periodMs) / steps - elapsed) };
}

/**
 * Plays a stepped indicator on the shared clock: it holds `hold` until the next step turns over, then loops
 * `loop` (which starts on that step) for as long as it lives. Every indicator so turns its steps at the same
 * instant, wherever and whenever it mounted, and they share frames. It ignores Reduce Motion
 * (indicator-motion: "Hoorse ignores the system Reduce Motion setting").
 */
let loopsRunning = 0;
/** How many shared-clock indicators are looping now (a test seam: a headless run reads it through the dev entry). */
export function indicatorLoopsRunning(): number {
  return loopsRunning;
}

export function playOnSharedClock(
  motion: Pick<Motion, "play" | "stop">,
  remainingMs: number,
  hold: MotionSpec["keyframes"],
  loop: MotionSpec,
  firstPass?: MotionSpec,
): () => void {
  let active = true;
  let looping = false;
  void (async () => {
    const holding = await motion.play({ keyframes: hold, duration: remainingMs, easing: "linear", ignoreReduceMotion: true });
    if (!active || !holding.finished) return;
    if (firstPass) {
      const partial = await motion.play({ ...firstPass, ignoreReduceMotion: true });
      if (!active || !partial.finished) return;
    }
    looping = true;
    loopsRunning += 1;
    void motion.play({ ...loop, iterations: "infinite", ignoreReduceMotion: true });
  })();
  return () => {
    active = false;
    if (looping) {
      looping = false;
      loopsRunning -= 1;
    }
    motion.stop();
  };
}

/**
 * Runs `start` (an indicator on the shared clock; it returns its stop) while the app is not in the background. NSH draws
 * a frame for every running loop, and a minimized or hidden window shows none of them, so the loops stop there and start
 * again, from the clock's current step, when the app is back. Call it in a component body.
 */
export function whileIndicatorShown(start: () => () => void): void {
  effect(() => {
    if (lifecycle() === "background") return;
    return untracked(start);
  });
}

/** Mounts at the current clock step, finishes that sweep, then loops over the full track. */
export function playShimmerSweep(
  motion: Pick<Motion, "play" | "stop">,
  trackStart: number,
  trackEnd: number,
  steps: number,
  nowMs: number,
): () => void {
  const period = steps * INDICATOR_STEP_MS;
  const { step, remainingMs } = indicatorPhase(nowMs, period, steps);
  const position = (at: number) => trackStart + ((trackEnd - trackStart) * at) / steps;
  const held = position(step);
  const remainingSteps = steps - step - 1;
  const sweep = (start: number, count: number): MotionSpec => ({
    keyframes: { translateX: [start, trackEnd] },
    duration: count * INDICATOR_STEP_MS,
    easing: Easing.steps(count),
    frameRate: 30,
  });
  return playOnSharedClock(
    motion,
    remainingMs,
    { translateX: [held, held] },
    sweep(trackStart, steps),
    remainingSteps > 0 ? sweep(position(step + 1), remainingSteps) : undefined,
  );
}
