// The modifier keys held, for UI that changes while one is down: the sidebar's row numbers while
// Command is held (keyboard/use-shortcuts.ts beforeResolve/handleKeyUp, stores/keyboard-shortcuts-store.ts).
//
// NSH has no app-wide modifier state, so the shell gathers it from what the platform reports to the
// main window's root view (`ModifierKeysTracker` props in root.tsx):
// - `onKeyDown` / `onKeyUp` bubbling from a focused view, including a modifier's own transition
//   (`key` "Meta", "Shift", "Alt", "Control"). Native text inputs keep their keys, so while the
//   composer has the focus this source is silent.
// - `onMouseMove`, which also fires when a modifier changes while the pointer rests over the window.
// - The window losing the focus, which clears everything (a release elsewhere never arrives).
// With the pointer outside the window and a native input focused, a held modifier goes unseen.
import { signal } from "nsh";
import type { KeyEvent, Modifiers } from "nsh";

export interface ModifierKeys {
  /** Command. */
  meta: boolean;
  shift: boolean;
  /** Option. */
  alt: boolean;
  /** Control. */
  ctrl: boolean;
}

export const NO_MODIFIER_KEYS: ModifierKeys = Object.freeze({ meta: false, shift: false, alt: false, ctrl: false });

/** How long Command is held before the shortcut badges show (SHORTCUT_BADGE_DELAY_MS). */
export const SHORTCUT_BADGE_DELAY_MS = 150;

const held = signal<ModifierKeys>(NO_MODIFIER_KEYS);
const badges = signal(false);
let badgeTimer: ReturnType<typeof setTimeout> | null = null;
/** Shift went down while Command was held: no badges until Command is pressed again. */
let suppressed = false;

/** The modifier keys held (reactive). */
export const modifierKeys = (): ModifierKeys => held();

/**
 * The shortcut number badges (sidebar rows, ⌘1–⌘9) show: Command held, without Shift, for 150 ms
 * (reactive). Shift pressed meanwhile hides them until Command goes down again.
 */
export const shortcutBadgesVisible = (): boolean => badges();

function clearBadgeTimer() {
  if (badgeTimer !== null) clearTimeout(badgeTimer);
  badgeTimer = null;
}

function onTransition(previous: ModifierKeys, next: ModifierKeys) {
  if (!next.meta) {
    suppressed = false;
    clearBadgeTimer();
    badges.set(false);
    return;
  }
  if (next.shift && !previous.shift) {
    suppressed = true;
    clearBadgeTimer();
    badges.set(false);
    return;
  }
  if (!previous.meta && !next.shift && !suppressed) {
    clearBadgeTimer();
    badgeTimer = setTimeout(() => {
      badgeTimer = null;
      if (held().meta && !suppressed) badges.set(true);
    }, SHORTCUT_BADGE_DELAY_MS);
  }
}

function setHeld(next: ModifierKeys) {
  const previous = held();
  if (
    previous.meta === next.meta &&
    previous.shift === next.shift &&
    previous.alt === next.alt &&
    previous.ctrl === next.ctrl
  ) {
    return;
  }
  held.set(next);
  onTransition(previous, next);
}

function fromModifiers(modifiers: Modifiers): ModifierKeys {
  return { meta: modifiers.platform, shift: modifiers.shift, alt: modifiers.alt, ctrl: modifiers.control };
}

/** Records the modifiers an event reports as held (a pointer event's `modifiers`). */
export function noteModifiers(modifiers: Modifiers): void {
  setHeld(fromModifiers(modifiers));
}

/**
 * Records a key transition: the modifiers held after it, and a modifier's own key going down or
 * up (some sources report a modifier's own transition before its flag changes).
 */
export function noteKeyEvent(event: KeyEvent, down: boolean): void {
  const next = fromModifiers(event.modifiers);
  switch (event.key) {
    case "Meta":
      next.meta = down;
      break;
    case "Shift":
      next.shift = down;
      break;
    case "Alt":
      next.alt = down;
      break;
    case "Control":
      next.ctrl = down;
      break;
  }
  setHeld(next);
}

/** Forgets every held modifier (the window lost the focus). */
export function resetModifierKeys(): void {
  setHeld(NO_MODIFIER_KEYS);
}

/** The root view props that feed the tracker; root.tsx spreads them on the window's root view. */
export const modifierTrackingProps = {
  onKeyDown: (event: KeyEvent) => noteKeyEvent(event, true),
  onKeyUp: (event: KeyEvent) => noteKeyEvent(event, false),
  onMouseMove: (event: { modifiers: Modifiers }) => noteModifiers(event.modifiers),
};