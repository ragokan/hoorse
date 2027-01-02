import { type JSX, View } from "nsh";
import { weightClass } from "../design/weights";
import { NO_LIGATURES_CLASS } from "./fonts";
import { appearanceReady, startAppearance } from "./store";

/**
 * Applies the saved appearance before anything shows: renders nothing until the
 * first `setTheme`, then `children`. Mount it once, inside the
 * window, around the app's content.
 */
export function AppearanceProvider(props: { children?: JSX.Element }) {
  void startAppearance();
  return (
    // Text and Inputs draw with the platform's font smoothing (NSH's `fontSmoothing: "auto"`, the default), so they match.
    // The regular weight at the user's offset and ligatures off are the defaults every Text inherits down the tree.
    <View class={`flex-1 ${weightClass("regular")} ${NO_LIGATURES_CLASS}`}>
      <If when={appearanceReady()}>{props.children}</If>
    </View>
  );
}