// The toolbar floors are defined here.
import { composerToolbarGeometry, TOOLBAR_LABEL_PADDING, TOOLBAR_PILL_GAP, type ToolbarLabelSize } from "./geometry";

const DENSITIES = ["full", "condensed", "tight", "compact", "iconOnly"] as const;
export type ControlDensity = typeof DENSITIES[number];
const HYSTERESIS = 12;
const MODEL_FAMILY_WIDTH = 56;

/** Keeps the current density until the new one fits, with hysteresis around each floor. */
export function controlDensity(
  width: number,
  current: ControlDensity,
  controls: {
    thinking: boolean;
    mode: boolean;
    speed?: string;
    fontScale: number;
    /** The pointer label's width against the 13 pt the label widths below were drawn for (the picker's 14 pt, or the
     * New session screen's 15.5 pt content label), already scaled by the UI size. Touch keeps `fontScale`. */
    labelScale: number;
    labelSize: ToolbarLabelSize;
    touch: boolean;
    compact: boolean;
  },
): ControlDensity {
  const { thinking, mode, speed } = controls;
  const { disc, gap, glyph, caret: caretSize } = composerToolbarGeometry(controls.touch, controls.compact, controls.labelSize);
  const fontScale = Number.isFinite(controls.fontScale) ? Math.max(1, controls.fontScale) : 1;
  const labelScale = Number.isFinite(controls.labelScale) ? Math.max(1, controls.labelScale) : 1;
  // Touch keeps its earlier floors; the pointer floors follow the actual picker label width (13 pt at the original
  // calibration) and the chrome and caret follow the geometry's own glyph and caret sizes.
  const label = controls.touch ? fontScale : labelScale;
  const total = (widths: number[]) => widths.reduce((sum, next) => sum + next, (widths.length - 1) * gap);
  const chrome = TOOLBAR_LABEL_PADDING * 2 + glyph + TOOLBAR_PILL_GAP;
  const caret = TOOLBAR_PILL_GAP + caretSize;
  const modelFamily = chrome + MODEL_FAMILY_WIDTH * label;
  const full = [chrome + caretSize + 70 * label];
  const condensed = [chrome + 60 * label];
  const tight = [modelFamily];
  if (thinking) {
    full.push(chrome + caret + 48 * label);
    condensed.push(disc);
    tight.push(disc);
  }
  if (speed) {
    full.push(chrome + caret + Array.from(speed).length * 7 * label);
    condensed.push(disc);
    tight.push(disc);
  }
  if (mode) {
    full.push(chrome + caret + 96 * label);
    condensed.push(chrome + 96 * label);
    tight.push(disc);
  }
  const floors = [total(full), total(condensed), total(tight), modelFamily, 0];
  const from = DENSITIES.indexOf(current);
  const first = controls.compact ? DENSITIES.indexOf("compact") : 0;
  return DENSITIES.find((_, index) => index >= first && width >= floors[index]! + (index < from ? HYSTERESIS : index === from ? -HYSTERESIS : 0)) ?? "iconOnly";
}

export const foldedControls = (density: ControlDensity) => density === "compact" || density === "iconOnly";
