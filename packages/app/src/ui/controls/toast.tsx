import { type JSX, signal, View } from "nsh";
import { Toast as BaseToast } from "nsh/base";
import { Icon, type IconName } from "../icons/Icon";
import { MOTION } from "../motion";
import { type ColorToken, UiText } from "../text";
import { Button } from "./button";
import { cx } from "./shared";

export type ToastVariant = "default" | "info" | "success" | "warning" | "error";

interface ToastAction {
  /** The text button's label, e.g. "Undo". */
  label: string;
  /** Runs when it is pressed; the toast closes first. */
  onPress: () => void;
}

export interface ToastShowOptions {
  variant?: ToastVariant;
  /** A glyph in place of the variant's. */
  icon?: IconName;
  /** Milliseconds before it goes (default 2200, or `TOAST_ACTION_MS` with an `action`; `null` stays). */
  durationMs?: number | null;
  testID?: string;
  /** A small text button after the message. */
  action?: ToastAction;
}

/** How long a toast with an action stays (5 s): long enough to read its button and tap it on a phone; the 2200 ms default is not. */
const TOAST_ACTION_MS = 5000;

interface ToastState {
  id: number;
  message: string | JSX.Element;
  variant: ToastVariant;
  icon?: IconName;
  status: "starting" | "present" | "ending";
  testID?: string;
  action?: ToastAction;
}

/** The app's toasts: one at a time, the newest replacing the last. */
export interface ToastStore {
  /** The toast showing now (reactive). */
  current(): ToastState | null;
  show(message: string | JSX.Element, options?: ToastShowOptions): () => void;
  copied(label?: string): () => void;
  error(message: string): () => void;
  dismiss(): void;
}

const FADE_MS = 140;

function createToastStore(): ToastStore {
  const current = signal<ToastState | null>(null);
  let nextToastId = 1;
  let dismissTimer: ReturnType<typeof setTimeout> | null = null;

  function clearDismissTimer() {
    if (dismissTimer !== null) clearTimeout(dismissTimer);
    dismissTimer = null;
  }

  function dismiss(id: number) {
    const toastNow = current();
    if (!toastNow || toastNow.id !== id) return;
    current.set({ ...toastNow, status: "ending" });
    setTimeout(() => {
      if (current()?.id === id) current.set(null);
    }, FADE_MS);
  }

  const store: ToastStore = {
    current,
    show(message, options) {
      clearDismissTimer();
      const id = nextToastId++;
      const action = options?.action;
      current.set({
        id,
        message,
        variant: options?.variant ?? "default",
        icon: options?.icon,
        status: "present",
        testID: options?.testID,
        // The press closes the toast, then runs the action.
        action: action && {
          label: action.label,
          onPress: () => {
            dismiss(id);
            action.onPress();
          },
        },
      });
      const fallback = action ? TOAST_ACTION_MS : MOTION.toast;
      const duration = options?.durationMs === undefined ? fallback : options.durationMs;
      if (duration !== null) dismissTimer = setTimeout(() => dismiss(id), Math.max(0, duration));
      return () => dismiss(id);
    },
    copied(label) {
      return store.show(label ? `Copied ${label}` : "Copied", { variant: "success" });
    },
    error(message) {
      return store.show(message, { variant: "error", durationMs: 3200 });
    },
    dismiss() {
      const t = current();
      if (t) dismiss(t.id);
    },
  };
  return store;
}

/**
 * The toast API: one toast at a time, the newest replacing the last.
 * `toast.show(message, { variant })`, `toast.copied(label?)`, `toast.error(message)` (3200 ms).
 * Returns a function that dismisses it.
 */
export const toast: ToastStore = createToastStore();

const BORDER: Record<ToastVariant, string> = {
  default: "border-border",
  info: "border-palette-blue-300/22",
  success: "border-border",
  warning: "border-palette-amber-500/22",
  error: "border-destructive/22",
};

const DEFAULT_ICON: Record<ToastVariant, { name: IconName; color: ColorToken } | null> = {
  default: null,
  info: { name: "info", color: "palette-blue-300" },
  success: { name: "circle-check", color: "foreground" },
  warning: { name: "triangle-alert", color: "palette-amber-500" },
  error: { name: "triangle-alert", color: "destructive-text" },
};

/**
 * Where toasts show: at the top, 8 pt below `topOffset`, or, with `bottomOffset`, at the bottom, 8 pt above it;
 * 16 pt from the sides, centered, 92 % wide up to 480. The toast: `surface0`, radius 12, 1 px border (`border`; blue 300 info, amber 500 warning,
 * destructive error at 22 %, the mockup's `.errbox` ring), padding 12×8, gap 8, shadow md, an 18 pt glyph and the message `base`; 140 ms fades.
 * Mount once over the app's content (an absolutely positioned layer).
 */
export function ToastHost(props: { topOffset?: number; bottomOffset?: number }) {
  return (
    <View
      class="absolute left-4 right-4 items-center"
      style={{
        top: props.bottomOffset === undefined ? (props.topOffset ?? 0) + 8 : undefined,
        bottom: props.bottomOffset === undefined ? undefined : props.bottomOffset + 8,
        pointerEvents: "box-none",
      }}
    >
      <View class="w-[92%] max-w-[480px] items-center" style={{ pointerEvents: "box-none" }}>
        <If when={toast.current()}>
          {(t) => (
            <BaseToast
              transitionStatus={t().status}
              swipeDirection={null}
              accessibilityLabel={typeof t().message === "string" ? (t().message as string) : undefined}
              testID={t().testID ?? "toast"}
              class={cx(
                "max-w-full flex-row items-center gap-2 self-center rounded-(--radius-container) border bg-surface0 px-3 py-2 shadow-md transition-opacity",
                BORDER[t().variant],
              )}
              style={{ transitionDuration: FADE_MS }}
              startingClass="opacity-0"
              endingClass="opacity-0"
            >
              <If when={t().icon ? { name: t().icon!, color: "foreground" as ColorToken } : DEFAULT_ICON[t().variant]}>
                {(icon) => (
                  <View class="items-center justify-center">
                    <Icon name={icon().name} size={18} color={icon().color} />
                  </View>
                )}
              </If>
              <View class="min-w-0 shrink">
                {typeof t().message === "string" ? <UiText size="base">{t().message as string}</UiText> : (t().message as JSX.Element)}
              </View>
              <If when={t().action}>
                {(action) => (
                  <Button variant="ghost" size="sm" accessibilityLabel={action().label} testID="toast-action" onPress={action().onPress}>
                    {action().label}
                  </Button>
                )}
              </If>
            </BaseToast>
          )}
        </If>
      </View>
    </View>
  );
}
