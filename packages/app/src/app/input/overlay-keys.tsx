// Overlay key ownership (docs/keyboard-shortcuts.md › Overlay
// ownership and Focus scopes). While an overlay is open it owns the keys it handles, and the shell's
// shortcuts on those keys stand down: the overlay's own handling gets them (an NSH Dialog's native
// Escape, a Popover's, the overlay's own `keymap` bindings). A modal overlay (a dialog or sheet) owns
// every key: no shell shortcut fires under it except the actions it lists.
//
// NSH needs this because a `keymap` binding that fires consumes its key, before a Dialog's
// `closeOnEscape`, and the newest binding of a key wins: the shell's Escape (Settings' close) would
// otherwise take Escape from a dialog open over Settings.
import { cleanup, effect, signal, untracked, View, type JSX } from "nsh";
import { canonicalKeystroke } from "../actions/keystroke";

export interface OverlayKeyClaim {
  /**
   * The keystrokes the overlay handles itself (default `["escape"]`): the shell's shortcuts on them,
   * and chords that use them, are unbound while the claim holds.
   */
  keys?: readonly string[];
  /**
   * A dialog or sheet: while it is open no shell shortcut fires, whatever key. Menu key equivalents
   * of actions stand down too.
   */
  modal?: boolean;
  /**
   * Actions that act on the overlay itself and keep their keys under this claim (Open project
   * restarts Add project).
   */
  allowedActions?: readonly string[];
}

interface Claim {
  keys: ReadonlySet<string>;
  modal: boolean;
  allowed: ReadonlySet<string>;
}

const claims = signal<readonly Claim[]>([]);

/**
 * Claims keys for an overlay until the returned function is called (idempotent). Prefer
 * `useOverlayKeys` in a component, or `OverlayFocusScope` around an overlay's host.
 */
export function claimOverlayKeys(claim: OverlayKeyClaim = {}): () => void {
  const entry: Claim = {
    keys: new Set((claim.keys ?? ["escape"]).map(canonicalKeystroke)),
    modal: claim.modal === true,
    allowed: new Set(claim.allowedActions ?? []),
  };
  claims.set([...untracked(claims), entry]);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    claims.set(untracked(claims).filter((e) => e !== entry));
  };
}

/**
 * Claims keys while `open()` is true (reactive), and releases them as it closes or unmounts. `claim`
 * may be a function, read reactively: the claim follows it (a dialog whose allowed actions change).
 */
export function useOverlayKeys(open: () => boolean, claim?: OverlayKeyClaim | (() => OverlayKeyClaim)): void {
  effect(() => {
    if (!open()) return;
    const current = typeof claim === "function" ? claim() : claim;
    return untracked(() => claimOverlayKeys(current));
  });
}

/** An overlay owns keys now (reactive). */
export const overlayKeysClaimed = (): boolean => claims().length > 0;

/** A modal overlay is open (reactive). */
export const modalOverlayOpen = (): boolean => claims().some((c) => c.modal);

const strokesOf = (keystroke: string): string[] => canonicalKeystroke(keystroke).split(" ").filter(Boolean);

/**
 * Whether an open overlay owns `keystroke` (reactive): a modal one owns every key. A screen's own
 * `keymap` binding behind overlays stands down while this is true, as the shell's do (History's
 * Escape clearing its selection). An overlay's own bindings do not ask: they are the owner.
 */
export function overlayOwnsKey(keystroke: string): boolean {
  const strokes = strokesOf(keystroke);
  return claims().some((c) => c.modal || strokes.some((s) => c.keys.has(s)));
}

/** Whether the shell may bind action `actionId` on `keystroke` now (reactive): no claim refuses it. */
export function overlayAllowsShortcut(actionId: string, keystroke: string): boolean {
  const list = claims();
  if (!list.length) return true;
  const strokes = strokesOf(keystroke);
  return list.every((c) => c.allowed.has(actionId) || (!c.modal && !strokes.some((s) => c.keys.has(s))));
}

export interface OverlayFocusScopeProps {
  /** What the scope claims while the focus is inside it (default: Escape). */
  claim?: OverlayKeyClaim;
  /** Default `"absolute inset-0"`: over its parent, letting presses through to what is under it. */
  class?: string;
  testID?: string;
  children?: JSX.Element;
}

/**
 * Claims keys while the keyboard focus is inside it: an overlay host's content, including dialogs
 * declared inside it (a dialog takes the focus as it opens, and its content counts as inside the
 * view it is declared in). The shell wraps its overlay layer, `OverlaySlot`, the confirm dialog host
 * and HoorseApp's children in one. A page wraps a dialog it declares the same way, or calls
 * `useOverlayKeys` with the dialog's `open`.
 */
export function OverlayFocusScope(props: OverlayFocusScopeProps): JSX.Element {
  let release: (() => void) | null = null;
  const drop = () => {
    release?.();
    release = null;
  };
  // A view removed with the focus inside it hears no focus-out.
  cleanup(drop);
  return (
    <View
      class={props.class ?? "absolute inset-0"}
      style={{ pointerEvents: "box-none" }}
      testID={props.testID}
      onFocusIn={() => {
        release ??= claimOverlayKeys(props.claim);
      }}
      onFocusOut={drop}
    >
      {props.children}
    </View>
  );
}