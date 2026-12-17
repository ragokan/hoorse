// The press-area floors as hit slop: 44 pt for touch, 28 pt for the Mac pointer (`TOUCH_TARGET`, `POINTER_TARGET`).
// Per-edge objects let a side stop at half the gap to its neighbour; NSH's Pressable and IconButton take them.
import type { Edges } from "nsh";
import { controlSizing, type ControlSizing, POINTER_TARGET, TOUCH_TARGET } from "../mobile/sizing";

/** The press-area side for a sizing: 44 pt touch, 28 pt pointer. */
function floorFor(sizing: ControlSizing): number {
  return sizing === "touch" ? TOUCH_TARGET : POINTER_TARGET;
}

/** The slop on one side that lifts a `frame`-point square to the press floor; 0 once it meets it. */
export function floorSlop(frame: number, sizing: ControlSizing = controlSizing()): number {
  return Math.max(0, (floorFor(sizing) - frame) / 2);
}

/**
 * The row-icon press-area rule: the vertical sides reach the floor; the horizontal sides are at most half of `gap`,
 * the space between side-by-side buttons, so their press areas never meet. Without a gap every side reaches.
 */
export function rowIconHitSlop(frame: number, gap?: number, sizing: ControlSizing = controlSizing()): Partial<Edges> {
  const slop = floorSlop(frame, sizing);
  const horizontal = gap === undefined ? slop : Math.min(slop, gap / 2);
  return { top: slop, bottom: slop, left: horizontal, right: horizontal };
}

/** Where a button sits in a run of row icons: alone, at an end of the run, or between two neighbours. */
export type RowIconPlacement = "only" | "first" | "middle" | "last";

/**
 * The row-icon rule for one button of a run: the vertical sides reach the floor; each side toward a neighbour
 * takes at most half of `gap`, while a free outer side of the run reaches the floor. Two close neighbours still
 * cap each other inside the gap, so their press areas meet without overlapping.
 */
export function rowIconRunHitSlop(
  frame: number,
  gap: number | undefined,
  placement: RowIconPlacement,
  sizing: ControlSizing = controlSizing(),
): Partial<Edges> {
  const slop = floorSlop(frame, sizing);
  const inner = gap === undefined ? slop : Math.min(slop, gap / 2);
  return {
    top: slop,
    bottom: slop,
    left: placement === "only" || placement === "first" ? slop : inner,
    right: placement === "only" || placement === "last" ? slop : inner,
  };
}

/** Vertical-only press slop: the top and bottom sides reach the floor; left and right stay the frame's. */
export function verticalHitSlop(frame: number, sizing: ControlSizing = controlSizing()): Partial<Edges> {
  const slop = floorSlop(frame, sizing);
  return { top: slop, bottom: slop };
}

/** The press slop for a frame, never less than `minimum` (keeps an existing pointer slop while reaching the touch floor). */
export function slopAtLeast(frame: number, minimum: number, sizing: ControlSizing = controlSizing()): number {
  return Math.max(minimum, floorSlop(frame, sizing));
}

/**
 * A field's trailing clear button: the touch floor on top, bottom and its free side, and at most half of `gap`
 * toward the input, so its slop does not steal taps meant for the text. The pointer keeps `pointerSlop` on every side.
 */
export function clearButtonHitSlop(frame: number, gap: number, pointerSlop: number, sizing: ControlSizing = controlSizing()): number | Partial<Edges> {
  if (sizing !== "touch") return pointerSlop;
  const slop = floorSlop(frame, sizing);
  return { top: slop, bottom: slop, left: Math.min(slop, gap / 2), right: slop };
}
