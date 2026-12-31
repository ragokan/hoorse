// The bottom placement and the inline capacity are measured separately from the fullscreen editor.
import { computed, effect, signal, untracked, windowSize } from "nsh";
import { contentKeyboardShift, HEADER_INNER_HEIGHT, isCompact, isNative, resolveKeyboardLift, safeInsets } from "../../../app";

const CONTENT_SPACING = 16;
/** On a phone the composer sits this far above the safe area: the mockup's `.pcmp`, 4 above its home bar. */
const PHONE_SAFE_AREA_GAP = 4;

/** The inline limit stays tied to the stationary viewport, including while fullscreen. */
/** `compactShare`: how much of a phone's page the composer and what docks over it may take. */
export function useComposerDock(centered?: () => boolean, compactShare = 0.6) {
  const viewport = signal<{ width: number; height: number } | null>(null);
  const shift = contentKeyboardShift();
  const padding = () => Math.max(safeInsets().bottom + (isNative && isCompact() ? PHONE_SAFE_AREA_GAP : 0), CONTENT_SPACING);
  // Over the keyboard the composer keeps CONTENT_SPACING: what the padding already holds above the safe area counts.
  const keyboardGap = () => safeInsets().bottom + CONTENT_SPACING - padding();
  const balance = HEADER_INNER_HEIGHT + 24;
  const height = () => viewport()?.height ?? windowSize().height - safeInsets().top;
  const reserve = signal(0);
  let previousWidth = 0;
  let previousKeyboard = 0;
  effect(() => {
    if (!isNative) return;
    const width = windowSize().width;
    const height = shift();
    // Closing the keyboard must not grow an overlong draft. A different width drops the
    // previous keyboard geometry until a new show/resize event supplies a reservation.
    if (width !== previousWidth) reserve.set(0);
    if (height > 0 && height !== previousKeyboard) reserve.set(height);
    previousWidth = width;
    previousKeyboard = height;
  });
  const capacity = computed(() => {
    if (!isNative && !isCompact()) return undefined;
    const reserved = shift() || reserve();
    const available = centered?.()
      ? Math.min(height() - balance, height() - safeInsets().bottom - reserved)
      : height() - reserved - Math.min(keyboardGap(), reserved);
    return Math.max(0, available - 5) * (isCompact() ? compactShare : 1);
  });
  return {
    shift,
    padding,
    keyboardGap,
    balance,
    capacity,
    centeredClearance(formHeight: number) {
      return Math.max(0, (height() + balance - formHeight) / 2 - safeInsets().bottom);
    },
    keyboardLayoutOffset(enabled: boolean, bottomClearance = 0, gap = keyboardGap()) {
      if (!isNative) return undefined;
      // The native renderers check a focused input against the layout (UIKit pans the whole page if it is covered;
      // Android's native list scrolls it into view again): a layout offset keeps the input clear before those checks,
      // where a view transform alone leaves it covered as far as the layout is concerned.
      return { top: -resolveKeyboardLift({ shift: shift(), enabled, bottomClearance, keyboardGap: gap }) };
    },
    fullscreenPadding: () => ({
      paddingTop: safeInsets().top,
      paddingRight: isCompact() ? safeInsets().right : 0,
      paddingBottom: safeInsets().bottom + shift(),
      paddingLeft: isCompact() ? safeInsets().left : 0,
    }),
    measure(size: { width: number; height: number }) {
      const previous = untracked(viewport);
      if (size.width > 0 && size.height > 0 && (previous?.width !== size.width || previous.height !== size.height)) viewport.set(size);
    },
  };
}
