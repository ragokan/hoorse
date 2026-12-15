// The toolbar floors from composer/agent-controls/layout.ts.
import { composerToolbarGeometry, TOOLBAR_CARET_SIZE, TOOLBAR_LABEL_PADDING, TOOLBAR_PILL_GAP } from "./geometry";

const DENSITIES = ["full", "condensed", "tight", "compact", "iconOnly"] as const;
export type ControlDensity = typeof DENSITIES[number];
const HYSTERESIS = 12;
const MODEL_FAMILY_WIDTH = 56;

/** Keeps the current density until the new one fits, with hysteresis around each floor. */
export function controlDensity(
  width: number,
  current: ControlDensity,
  controls: { thinking: boolean; mode: boolean; speed?: string; fontScale: number; touch: boolean; compact: boolean },
): ControlDensity {
  const { thinking, mode, speed } = controls;
  const { disc, gap, glyph } = composerToolbarGeometry(controls.touch, controls.compact);
  const scale = Number.isFinite(controls.fontScale) ? Math.max(1, controls.fontScale) : 1;
  const total = (widths: number[]) => widths.reduce((sum, next) => sum + next, (widths.length - 1) * gap);
  const chrome = TOOLBAR_LABEL_PADDING * 2 + glyph + TOOLBAR_PILL_GAP;
  const caret = TOOLBAR_PILL_GAP + TOOLBAR_CARET_SIZE;
  const modelFamily = chrome + MODEL_FAMILY_WIDTH * scale;
  const full = [chrome + TOOLBAR_CARET_SIZE + 70 * scale];
  const condensed = [chrome + 60 * scale];
  const tight = [modelFamily];
  if (thinking) {
    full.push(chrome + caret + 48 * scale);
    condensed.push(disc);
    tight.push(disc);
  }
  if (speed) {
    full.push(chrome + caret + Array.from(speed).length * 7 * scale);
    condensed.push(disc);
    tight.push(disc);
  }
  if (mode) {
    full.push(chrome + caret + 96 * scale);
    condensed.push(chrome + 96 * scale);
    tight.push(disc);
  }
  const floors = [total(full), total(condensed), total(tight), modelFamily, 0];
  const from = DENSITIES.indexOf(current);
  const first = controls.compact ? DENSITIES.indexOf("compact") : 0;
  return DENSITIES.find((_, index) => index >= first && width >= floors[index]! + (index < from ? HYSTERESIS : index === from ? -HYSTERESIS : 0)) ?? "iconOnly";
}

export const foldedControls = (density: ControlDensity) => density === "compact" || density === "iconOnly";
