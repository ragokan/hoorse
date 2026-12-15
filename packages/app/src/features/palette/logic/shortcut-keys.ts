// Shell keystrokes ("mod+shift+[", "escape escape") as ui Kbd chords: one combo per stroke, key
// names as the source's ShortcutKey (`Esc`, `Enter`, `Backspace`, `Up`…). A bare Shift+/ shows as "?",
// as the source's "Shift+?" binding does (`defaultDisplayKeys: ["?"]`); Mod+Shift+/ stays ⇧⌘/.
const KEY_NAMES: Record<string, string> = {
  escape: "Esc",
  enter: "Enter",
  backspace: "Backspace",
  space: "Space",
  left: "Left",
  right: "Right",
  up: "Up",
  down: "Down",
  tab: "Tab",
  delete: "Delete",
  plus: "=",
  minus: "-",
};

function comboKeys(stroke: string): string[] {
  const parts = stroke.split("+").filter(Boolean);
  const modifiers = new Set(["mod", "shift", "alt", "ctrl", "meta", "cmd"]);
  const mods = parts.filter((part) => modifiers.has(part));
  const key = parts.find((part) => !modifiers.has(part)) ?? "";
  const normalized = mods.map((mod) => (mod === "cmd" ? "meta" : mod));
  if (key === "/" && normalized.length === 1 && normalized[0] === "shift") return ["?"];
  return [...normalized, KEY_NAMES[key] ?? key];
}

/** One keystroke (strokes separated by spaces) as a Kbd chord. */
export function keystrokeChord(keystroke: string): string[][] {
  return keystroke.trim().split(/\s+/).filter(Boolean).map(comboKeys);
}

/** The first keystroke of an action's shortcut list as a Kbd chord, or undefined without one. */
export function firstShortcutChord(keystrokes: readonly string[]): string[][] | undefined {
  const first = keystrokes[0];
  return first ? keystrokeChord(first) : undefined;
}
