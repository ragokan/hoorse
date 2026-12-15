// `onDismiss` for the dialogs over `nsh/base`'s Dialog: the dialog has gone, once per closing.
import { cleanup, effect, untracked } from "nsh";

/**
 * A closing NSH never reports is called this long after `open` went false: headless runs don't report a
 * dialog the app closes (macOS reports it after its fade, about 205 ms later; a user's close, at once).
 */
export const DISMISS_FALLBACK_MS = 250;

/**
 * Calls `onDismiss()` once per closing of a dialog shown while `open()`: when `nsh/base` reports it has gone
 * (pass `closed` as its `onClose`), else `DISMISS_FALLBACK_MS` after `open` went false. Reopening first
 * cancels the pending call.
 */
export function dismissal(open: () => boolean, onDismiss: () => void): { closed: () => void } {
  let session = 0;
  let reported = 0;
  let wasOpen = false;
  let timer: number | undefined;
  const fire = (closing: number) => {
    clearTimeout(timer);
    timer = undefined;
    if (closing === 0 || reported === closing) return;
    reported = closing;
    onDismiss();
  };
  effect(() => {
    const isOpen = open();
    untracked(() => {
      if (isOpen && !wasOpen) {
        clearTimeout(timer);
        timer = undefined;
        session++;
      } else if (!isOpen && wasOpen) {
        const closing = session;
        timer = setTimeout(() => fire(closing), DISMISS_FALLBACK_MS);
      }
      wasOpen = isOpen;
    });
  });
  cleanup(() => clearTimeout(timer));
  return { closed: () => fire(session) };
}