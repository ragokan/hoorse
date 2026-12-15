// Focus regions: a part of a screen that owns keys while the keyboard focus is inside it
// (docs/history.md › Keyboard ownership). An action conditioned on `region.owns()` is bound only
// then, so its key goes on to the default elsewhere: Cmd+A selects text in a field and selects
// every History row in the list.
import { cleanup, signal, untracked, View, type JSX, type StyleProp, type ViewRef, type ViewStyle } from "nsh";
import { overlayKeysClaimed } from "./overlay-keys";

export interface FocusRegion {
  /** The keyboard focus is inside the region (reactive). */
  owns(): boolean;
  /**
   * Puts the focus on the region, as Tab would (macOS clicks leave the focus where it was: a row's
   * press calls this).
   */
  focus(): void;
  /**
   * Takes the focus only when no overlay owns keys and no other region holds it. NSH does not say
   * which view holds the focus, so a text field outside every region does not count: call it as the
   * screen opens, before its own fields take the focus. Returns whether it asked for the focus.
   */
  focusIfFree(): boolean;
}

interface RegionState extends FocusRegion {
  attach(node: ViewRef | null): void;
  setInside(inside: boolean): void;
}

const regionsInside = signal(0);

/** A region handle; render it with `<FocusRegionView region={…}>`. */
export function createFocusRegion(): FocusRegion {
  const inside = signal(false);
  let node: ViewRef | null = null;
  const region: RegionState = {
    owns: () => inside(),
    focus: () => node?.focus(),
    focusIfFree() {
      if (!node || untracked(overlayKeysClaimed) || untracked(regionsInside) > 0) return false;
      node.focus();
      return true;
    },
    attach(next) {
      node = next;
    },
    setInside(next) {
      if (untracked(inside) === next) return;
      inside.set(next);
      regionsInside.set(untracked(regionsInside) + (next ? 1 : -1));
    },
  };
  return region;
}

export interface FocusRegionViewProps {
  region: FocusRegion;
  /** Calls `region.focusIfFree()` as it mounts (History's list does). */
  focusOnMount?: boolean;
  /**
   * Whether the region's view is itself a Tab stop (default true: `region.focus()` can only land on a focusable
   * view, and NSH has no focusable-but-skipped-by-Tab view). A region that only
   * answers `owns()` (the focus is inside its controls) passes `false`: the controls are the stops, so the wrapper
   * adds none (a History row's Delete, the bulk bar, a row's error alert).
   */
  stop?: boolean;
  class?: string;
  style?: StyleProp<ViewStyle>;
  testID?: string;
  children?: JSX.Element;
}

/** The region's view: reports whether the focus is inside it; a focus stop unless `stop={false}`. */
export function FocusRegionView(props: FocusRegionViewProps): JSX.Element {
  const region = props.region as RegionState;
  cleanup(() => {
    region.setInside(false);
    region.attach(null);
  });
  return (
    <View
      ref={(node: ViewRef) => {
        region.attach(node);
        // A ref's commands run after the changes before them: the view exists by then.
        if (props.focusOnMount) region.focusIfFree();
      }}
      focusable={props.stop !== false}
      class={props.class}
      style={props.style}
      testID={props.testID}
      onFocusIn={() => region.setInside(true)}
      onFocusOut={() => region.setInside(false)}
    >
      {props.children}
    </View>
  );
}