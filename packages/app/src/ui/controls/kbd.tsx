import { platform, View } from "nsh";
import { isNative } from "../../app/platform/form-factor";
import { fontSizes } from "../appearance/store";
import { type ColorToken, UiText } from "../text";
import { cx } from "./shared";

/** How shortcuts are spelled (utils/format-shortcut.ts `ShortcutOs`). */
export type ShortcutOs = "mac" | "non-mac";

/** The spelling here (utils/shortcut-platform.ts `getShortcutOs`): Apple's symbols on the Mac and iOS, names elsewhere. */
export function shortcutOs(): ShortcutOs {
  return platform.os === "macos" || platform.os === "ios" ? "mac" : "non-mac";
}

/**
 * Whether shortcut chips show (keyboard/availability.ts `useHardwareKeyboardPresent`): iOS and Android detect no
 * hardware keyboard, so their shortcut hints are off (keyboard/internal/presence.ts); the desktops have one.
 */
export function hardwareKeyboardPresent(): boolean {
  return !isNative;
}

const KEY_DISPLAY: Record<string, string> = {
  Backspace: "⌫",
  Enter: "⏎",
  Esc: "Esc",
  Space: "␣",
  Left: "←",
  Right: "→",
  Up: "↑",
  Down: "↓",
};

function normalizeKey(key: string): string {
  if (!key) return "";
  if (KEY_DISPLAY[key]) return KEY_DISPLAY[key];
  if (key.length === 1) return key.toUpperCase();
  return key;
}

const MAC_ORDER = ["ctrl", "alt", "shift", "mod", "meta"];
const MAC_SYMBOLS: Record<string, string> = { mod: "⌘", shift: "⇧", alt: "⌥", ctrl: "⌃", meta: "⌘" };
const NON_MAC_LABELS: Record<string, string> = { mod: "Ctrl", shift: "Shift", alt: "Alt", ctrl: "Ctrl", meta: "Win" };

/**
 * One combo as `os` spells it (utils/format-shortcut.ts `formatShortcut`): `["mod","shift","k"]` is `⇧⌘K` on the
 * Mac and iOS, `Ctrl+Shift+K` elsewhere (Android).
 */
export function formatShortcut(keys: string[], os: ShortcutOs = shortcutOs()): string {
  if (os === "non-mac") return keys.map((k) => NON_MAC_LABELS[k] ?? normalizeKey(k)).filter(Boolean).join("+");
  const set = new Set(keys);
  const mods = MAC_ORDER.filter((k) => set.has(k)).map((k) => MAC_SYMBOLS[k] ?? "");
  const main = keys.filter((k) => !MAC_ORDER.includes(k)).map(normalizeKey).join("");
  return `${mods.join("")}${main}`;
}

/** The combos to draw, or `null` for none (`normalizeDisplayChord`: no keys, or an empty step). */
export function normalizeDisplayChord(chord?: string[][], keys?: string[]): string[][] | null {
  const combos = chord ?? (keys ? [keys] : []);
  if (combos.length === 0 || combos.some((c) => c.length === 0)) return null;
  return combos;
}

function Badge(props: { text: string; color: ColorToken }) {
  // The mockup's keycap: 10.5 px in a box 16 tall (1 px hairline, 4 across).
  const height = () => Math.round((fontSizes()["2xs"] * 16) / 10.5);
  return (
    <View class="justify-center rounded-[4px] border border-border-accent px-1" style={{ height: height() }}>
      <UiText control size="2xs" color={props.color}>
        {props.text}
      </UiText>
    </View>
  );
}

/**
 * Keyboard shortcut badge (Ink & Signal): `2xs` text in a `border-accent` hairline box 16 tall, radius 4, padding 4
 * across; a chord shows one badge per step, 4 apart. Renders nothing without keys, and nothing without a hardware
 * keyboard (`hardwareKeyboardPresent`: iOS and Android), so callers check neither. `color` is the text's (default
 * `foreground-secondary`; the add-project flow's footer keys are `foreground`).
 */
export function Kbd(props: { keys?: string[]; chord?: string[][]; color?: ColorToken; class?: string }) {
  const combos = () => (hardwareKeyboardPresent() ? normalizeDisplayChord(props.chord, props.keys) : null);
  return (
    <If when={combos()}>
      {(list: () => string[][]) => (
        <View class={cx("flex-row flex-wrap items-center gap-1", props.class)}>
          <Each of={list()} key="index">{(combo) => <Badge text={formatShortcut(combo())} color={props.color ?? "foreground-secondary"} />}</Each>
        </View>
      )}
    </If>
  );
}