// The Work card's press areas: a control smaller than the floor (28 pt pointer, 44 pt touch) keeps its visible
// size and gets hit slop up to the floor (ui/controls/hit-slop.ts, as icon-button.tsx does).
//   Contract: ~/.local/state/hoorse/work-card/INTERFACES.md §1, §9.2
import type { Edges } from "nsh";
import { floorSlop, rowIconHitSlop, verticalHitSlop } from "../../ui/controls/hit-slop";
import type { ControlSizing } from "../../ui/mobile/sizing";

/** The dismiss ✓'s visible square: 22 pt on the desktop, 30 pt on touch. */
export const DISMISS_SIZE: Record<ControlSizing, number> = { pointer: 22, touch: 30 };

/** A 12 pt text action's line height (`Open on the Board`, `GitHub`): about 17 pt. */
export const ACTION_HEIGHT = 17;

/** The dismiss ✓'s hit slop: its square reaches the floor on every side that has room. */
export function dismissHitSlop(sizing: ControlSizing): Partial<Edges> {
  return rowIconHitSlop(DISMISS_SIZE[sizing], undefined, sizing);
}

/** The Answer button's hit slop: its height (the dismiss ✓'s square) reaches the floor. */
export function answerHitSlop(sizing: ControlSizing): Partial<Edges> {
  return verticalHitSlop(DISMISS_SIZE[sizing], sizing);
}

/** A text action's hit slop: its height reaches the floor. */
export function actionHitSlop(sizing: ControlSizing): Partial<Edges> {
  return verticalHitSlop(ACTION_HEIGHT, sizing);
}

/** The press-area side a frame resolves to with its slop (for tests). */
export function pressSide(frame: number, sizing: ControlSizing): number {
  return frame + 2 * floorSlop(frame, sizing);
}
