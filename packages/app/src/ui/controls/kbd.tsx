import { keymap, View } from "nsh";
import { isNative } from "../../app/platform/form-factor";
import { fontSizes } from "../appearance/store";
import { type ColorToken, UiText } from "../text";
import { cx } from "./shared";

/**
 * Whether shortcut chips show: iOS and Android detect no hardware keyboard, so their shortcut hints are off; the
 * desktops have one.
 */
export function hardwareKeyboardPresent(): boolean {
  return !isNative;
}

const MODIFIERS = new Set(["mod", "shift", "alt", "ctrl", "meta"]);
// Names a chip shows that are not keystrokes: the help sheet's "?" (Shift+/) and the ⌘1-9 range. `keymap.label` throws on them.
const DISPLAY_ONLY = new Set(["?", "1-9"]);

/**
 * One combo as the platform spells it (`keymap.label`): `["mod","shift","k"]` is `⇧⌘K` on Apple platforms and in a
 * browser on one, `Ctrl+Shift+K` elsewhere. A combo of several plain keys (`["Up","Down"]`) joins their labels.
 */
export function formatShortcut(keys: string[]): string {
  const keysOnly = keys.filter((key) => !MODIFIERS.has(key)).map((key) => (DISPLAY_ONLY.has(key) ? key : keymap.label(key)));
  const mods = keys.filter((key) => MODIFIERS.has(key));
  // The modifiers' own spelling, from a label of them over a stand-in key: "⇧⌘" or "Ctrl+Shift+".
  const held = mods.length ? keymap.label([...mods, "a"].join("+")).slice(0, -1) : "";
  return keysOnly.length ? held + keysOnly.join("") : held.replace(/\+$/, "");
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
    <View class="justify-center rounded-(--radius-legacy-4) border border-border-accent px-1" style={{ height: height() }}>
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