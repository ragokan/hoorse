// components/ui/keyboard-dismiss.ts.
import { effect, Keyboard } from "nsh";

/**
 * Dismisses the software keyboard while `open()` turns true (`useDismissKeyboardOnOpen`): at once, on the next
 * frame and 150 ms later, since an input can take the focus back while a surface comes in. Call it in a
 * component's body; `enabled` (default true) turns it off.
 */
export function dismissKeyboardOnOpen(open: () => boolean, enabled: () => boolean = () => true): void {
  effect(() => {
    if (!enabled() || !open()) return;
    Keyboard.dismiss();
    const frame = requestAnimationFrame(() => Keyboard.dismiss());
    const timer = setTimeout(() => Keyboard.dismiss(), 150);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  });
}
