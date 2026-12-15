// Keystroke comparison: one keystroke in a fixed form, so two spellings of a key compare equal
// ("shift+mod+K" and "mod+shift+k"). Overlay claims compare the keys they own with it.

const MODIFIER_ORDER = ["mod", "ctrl", "alt", "shift"] as const;
const MODIFIER_ALIASES: Record<string, (typeof MODIFIER_ORDER)[number]> = {
  mod: "mod", cmdorctrl: "mod", cmd: "mod", command: "mod", meta: "mod", super: "mod",
  ctrl: "ctrl", control: "ctrl", alt: "alt", option: "alt", opt: "alt", shift: "shift",
};

/** One stroke in a fixed form (`"shift+mod+K"` → `"mod+shift+k"`). */
function canonicalStroke(stroke: string): string {
  const parts = stroke.toLowerCase().split("+");
  // "mod++" is invalid for keymap; a trailing "+" key is written "plus".
  const key = parts.pop() ?? "";
  const mods = new Set(parts.map((p) => MODIFIER_ALIASES[p] ?? p));
  return [...MODIFIER_ORDER.filter((m) => mods.has(m)), key].join("+");
}

/** A keystroke (strokes separated by spaces) in a fixed form, for comparing two keystrokes. */
export function canonicalKeystroke(keystroke: string): string {
  return keystroke.trim().split(/\s+/).filter(Boolean).map(canonicalStroke).join(" ");
}
