// The action catalog as the Command Center draws it: a row's title, icon and shortcut come from the shell's
// `DEFAULT_ACTIONS`. Shortcuts can't be rebound, so the keys are the shipped ones.
import { DEFAULT_ACTIONS, shortcutOf } from "../../../app";
import type { CommandCenterIconSpec, ShortcutKey } from "./contributions";
import { firstShortcutChord } from "./shortcut-keys";

const STROKES = new Set([1.7, 2, 2.2, 2.4]);

/** The catalog's title for a shell action id (the id itself when the catalog has none). */
export function actionTitle(id: string): string {
  return DEFAULT_ACTIONS[id]?.title ?? id;
}

/** The catalog icon for an action, at its Command Center stroke (`iconStrokeWidth`), or none. */
export function actionIcon(id: string): CommandCenterIconSpec | undefined {
  const defaults = DEFAULT_ACTIONS[id];
  if (!defaults?.icon) return undefined;
  const stroke = defaults.iconStrokeWidth;
  return stroke !== undefined && STROKES.has(stroke)
    ? { name: defaults.icon, strokeWidth: stroke as CommandCenterIconSpec["strokeWidth"] }
    : { name: defaults.icon };
}

/** An action's first shortcut as the row draws it, or none. */
export function actionKeys(id: string): ShortcutKey[][] | undefined {
  return firstShortcutChord(shortcutOf(id));
}