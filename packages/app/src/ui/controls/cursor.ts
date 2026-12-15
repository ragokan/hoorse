// The mouse pointer's shape, as Hoorse's desktop app shows it. NSH leaves the cursor of its own controls to the
// platform: Buttons and pressable views show the default arrow (as native macOS apps do), inputs the I-beam, resize
// handles their resize cursor, and TextView shows the pointing hand over the links inside markdown text itself.
//
// Hoorse opts into the hand only where it is expected or the only affordance: the composer's Send/Stop discs and
// inline file links in text, with `pressCursor(disabled, { hand: true })`. Every other pressable keeps the arrow:
// `pressCursor()` (and a disabled control) returns nothing.
//
// Only on the Mac and the web. React Native on the iPad and Android sets no cursor, so there these give nothing
// and the platform's pointer stays as it is (on the iPad NSH turns a cursor into a UIKit pointer effect, a
// pressable view's lift or highlight: nsh-platform-ios interaction.rs `pointer_style`).
// They are classes, not styles: a caller's own `cursor-*` class after them wins (later classes win).
import { isNative } from "../../app/platform/form-factor";

/** The cursors the app sets itself. */
export type CursorName = "pointer" | "grab" | "grabbing";

const CURSOR_CLASS: Record<CursorName, string> = {
  pointer: "cursor-pointer",
  grab: "cursor-grab",
  grabbing: "cursor-grabbing",
};

/** Whether this platform shows the cursors: the Mac and the web, not iOS or Android (`isNative`). */
export const SHOWS_CURSORS: boolean = !isNative;

/** The class that sets `cursor` where cursors are shown, else nothing (`""`). */
export function cursorClass(cursor: CursorName | null | undefined, shows: boolean = SHOWS_CURSORS): string {
  return shows && cursor ? CURSOR_CLASS[cursor] : "";
}

/** The opt-in of a pressable whose cursor is the pointing hand, and the test switch for the platform's cursors. */
export interface PressCursorOptions {
  /** The pointing hand: inline links in text and the composer's Send/Stop discs. Everything else keeps the arrow. */
  hand?: boolean;
  /** Whether this platform shows cursors; defaults to `SHOWS_CURSORS` (tests pass true or false). */
  shows?: boolean;
}

/**
 * A pressable's cursor: the platform's default arrow (`""`), or the pointing hand with `hand` while it takes presses;
 * nothing while disabled. NSH's own Button and pressable views show the arrow, so only inline text links and Send/Stop
 * pass `hand`. Put it before the caller's class.
 */
export function pressCursor(disabled?: boolean | null, options: PressCursorOptions = {}): string {
  return !disabled && options.hand ? cursorClass("pointer", options.shows ?? SHOWS_CURSORS) : "";
}
