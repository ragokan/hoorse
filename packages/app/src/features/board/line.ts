// The Board's text sizes (docs/board.md): its content lines are on the Work card's ladder, so Settings › Appearance › Work card
// size moves the Board and the Work card together. Chrome (headers, switches, chips, menus) keeps the interface ladder.
import { controlSizing } from "../../ui";
import { workLineSize, type WorkTextSize } from "../work/text";

/** A Board line's step on the Work card's ladder: primary (titles, rail events) or secondary (meta, checks, comments). */
export function boardLine(line: "primary" | "secondary"): WorkTextSize {
  return workLineSize(line, controlSizing() === "touch");
}
