// Keeping content above the software keyboard: the policy functions, over NSH's `keyboardFrame()`
// (the keyboard's height over the surface and its animation's duration) and `safeArea()`. NSH reports
// where the keyboard goes as it starts moving, and the views here animate there natively over the
// keyboard's own duration. Layout that should simply end at the keyboard uses
// `env(keyboard-inset-height)` (README › Mobile).
//
// A fill view here is a translate view that stops translating, on Android as on iOS.
import { context, createAnimatedValue, Easing, effect, keyboardFrame, safeArea, untracked, View, type JSX, type StyleProp, type ViewStyle } from "nsh";
import { isIOS, isNative } from "./form-factor";

/** policy.ts DEFAULT_IOS_KEYBOARD_INSET_MIN_HEIGHT: shorter than this on iOS is the accessory bar, not a keyboard. */
export const DEFAULT_IOS_KEYBOARD_INSET_MIN_HEIGHT = 120;

// ── Policy ──────────────────────────────────────────────────────────────────────────────────────

export function resolveKeyboardShift(input: {
  rawKeyboardHeight: number;
  keyboardProgress: number;
  bottomInset: number;
  isIos: boolean;
  iosMinHeight: number;
}): number {
  if (!(input.keyboardProgress > 0) || !(input.rawKeyboardHeight > 0)) return 0;
  // iOS can report a small accessory/prediction bar height during touch focus.
  if (input.isIos && input.rawKeyboardHeight < input.iosMinHeight) return 0;
  return Math.max(0, input.rawKeyboardHeight - input.bottomInset);
}

/** What the keyboard covers past what the content's container already keeps clear. */
export function resolveContentKeyboardShift(input: { shift: number; containerInset: number }): number {
  return Math.max(0, input.shift - input.containerInset);
}

/** Distance a KeyboardTranslateView lifts its content for a given keyboard shift. */
export function resolveKeyboardLift(input: {
  shift: number;
  enabled: boolean;
  bottomClearance: number;
  keyboardGap: number;
}): number {
  if (!input.enabled) return 0;
  // The gap opens over the shift's first points, so the view never rises at rest.
  return Math.max(0, input.shift - input.bottomClearance) + Math.min(input.keyboardGap, input.shift);
}

/** Reserve both endpoints during motion so content cannot grow into a closing keyboard. */
export function reserveKeyboardLayoutShift(input: { current: number; target: number; phase: "start" | "end" }): number {
  return input.phase === "start" ? Math.max(input.current, input.target) : input.target;
}

// ── The shift ───────────────────────────────────────────────────────────────────────────────────

/**
 * How far the keyboard covers the app above the safe area's bottom (`useKeyboardShift().shift`), where
 * it rests or is moving to: 0 while it is hidden, on the Mac and the web. Reactive.
 */
export function keyboardShift(): number {
  if (!isNative) return 0;
  const frame = keyboardFrame();
  return resolveKeyboardShift({
    rawKeyboardHeight: frame.height,
    keyboardProgress: frame.height > 0 ? 1 : 0,
    bottomInset: safeArea().bottom,
    isIos: isIOS,
    iosMinHeight: DEFAULT_IOS_KEYBOARD_INSET_MIN_HEIGHT,
  });
}

const ContainerInset = context<() => number>(() => 0);

/**
 * Tells the content inside that its container already keeps `inset` points clear of the keyboard
 * (a bottom sheet that pads for a focused input of its own): `contentKeyboardShift` takes it off.
 * Scopes add up.
 */
export function KeyboardContainerInsetScope(props: { inset: number; children?: JSX.Element }) {
  const outer = ContainerInset();
  return <ContainerInset.Provider value={() => outer() + props.inset}>{props.children}</ContainerInset.Provider>;
}

/**
 * The part of the shift the calling content keeps clear itself (`contentShift`): all of it, unless a
 * `KeyboardContainerInsetScope` pads for it. Call in a component's body; returns an accessor.
 */
export function contentKeyboardShift(): () => number {
  const inset = ContainerInset();
  return () => resolveContentKeyboardShift({ shift: keyboardShift(), containerInset: inset() });
}

/**
 * Modal overlays in window coordinates (`useKeyboardWindowInset`): the keyboard's overlap including
 * the safe area it covers, 0 while hidden or not `enabled`, and always 0 off iOS and Android.
 */
export function keyboardWindowInset(enabled = true): number {
  if (!enabled || !isNative) return 0;
  const shift = keyboardShift();
  return shift > 0 ? shift + safeArea().bottom : 0;
}

// ── Views ───────────────────────────────────────────────────────────────────────────────────────

export interface KeyboardTranslation {
  enabled: boolean;
  /** Space below the view's resting position that the keyboard may fill before the view moves. */
  bottomClearance: number;
  /** Distance the view rises beyond the keyboard's overlap of the safe area. */
  keyboardGap: number;
}

const Translation = context<KeyboardTranslation>({ enabled: false, bottomClearance: 0, keyboardGap: 0 });

/** keyboard/shift `useKeyboardAnchor`: how the nearest KeyboardTranslateView moves, and its lift at rest. */
export function keyboardAnchor(): { translation: KeyboardTranslation; reservedLift: () => number } {
  const translation = Translation();
  const shift = contentKeyboardShift();
  return { translation, reservedLift: () => resolveKeyboardLift({ shift: shift(), ...translation }) };
}

export interface KeyboardTranslateViewProps {
  enabled?: boolean;
  bottomClearance?: number;
  keyboardGap?: number;
  class?: string;
  style?: StyleProp<ViewStyle>;
  testID?: string;
  children?: JSX.Element;
}

/**
 * Lifts its content by the keyboard's overlap (KeyboardTranslateView): a transform, so its layout
 * stays where it rests. It moves with the keyboard over the keyboard's own duration. On the Mac and
 * the web it is a plain view (translate.tsx).
 */
export function KeyboardTranslateView(props: KeyboardTranslateViewProps) {
  const translation = (): KeyboardTranslation => ({
    enabled: props.enabled ?? true,
    bottomClearance: props.bottomClearance ?? 0,
    keyboardGap: props.keyboardGap ?? 0,
  });
  if (!isNative) {
    return (
      <View class={props.class} style={props.style} testID={props.testID}>
        <Translation.Provider value={{ enabled: false, bottomClearance: 0, keyboardGap: 0 }}>{props.children}</Translation.Provider>
      </View>
    );
  }
  const shift = contentKeyboardShift();
  const lift = createAnimatedValue(0);
  effect(() => {
    const to = -resolveKeyboardLift({ shift: shift(), ...translation() });
    const duration = keyboardFrame().duration;
    untracked(() => {
      if (duration > 0) void lift.timing(to, { duration, easing: Easing.out(Easing.ease) });
      else lift.set(to);
    });
  });
  return (
    <View class={props.class} style={[props.style, { translate: [0, lift] }]} testID={props.testID}>
      <Translation.Provider value={translation()}>{props.children}</Translation.Provider>
    </View>
  );
}

export interface KeyboardFillViewProps extends Omit<KeyboardTranslateViewProps, "enabled"> {
  /** Fill what the style lays it out over and keep the content above the keyboard (the fullscreen composer); off, ride the keyboard. */
  fill: boolean;
}

/** A KeyboardTranslateView that stops translating while it fills: the content then keeps clear of the keyboard itself. */
export function KeyboardFillView(props: KeyboardFillViewProps) {
  return (
    <KeyboardTranslateView
      enabled={!props.fill}
      bottomClearance={props.bottomClearance}
      keyboardGap={props.keyboardGap}
      class={props.class}
      style={props.style}
      testID={props.testID}
    >
      {props.children}
    </KeyboardTranslateView>
  );
}