import { Canvas, type JSX, View } from "nsh";
import { weightClass } from "../design/weights";
import { NO_LIGATURES_CLASS } from "./fonts";
import { appearanceReady, familiesPending, reportProbe, startAppearance } from "./store";

const PROBE_SIZE = 15;
const NARROW = "iiiiiiiiii";
const WIDE = "WWWWWWWWWW";
/** A family no Mac has: what an uninstalled family falls back to. */
const MISSING_FAMILY = "Hoorse Probe Missing Family";

/**
 * Measures the families the store waits for. Every probe names `system-ui` after its family, so a
 * missing family falls to the system font on every platform and the host logs no warning that no
 * listed family resolves: its widths then equal the missing family's. When the platform does not
 * measure (a headless test measures every text alike), the narrow and wide runs of the missing
 * family match too, and every family counts as installed: the stack's first entry wins.
 */
function FontProbe() {
  return (
    <View class="pointer-events-none absolute left-0 top-0 size-px opacity-0" accessibilityElementsHidden>
      <Canvas
        style={{ width: 1, height: 1 }}
        draw={(cx) => {
          const families = familiesPending();
          if (families.length === 0) return;
          const measure = (family: string) => {
            cx.font = `${PROBE_SIZE}px '${family}', system-ui`;
            return [cx.measureText(NARROW).width, cx.measureText(WIDE).width] as const;
          };
          const missing = measure(MISSING_FAMILY);
          const measuring = missing[0] !== missing[1];
          const results: Record<string, boolean> = {};
          for (const family of families) {
            const [narrow, wide] = measure(family);
            results[family] = !measuring || narrow !== missing[0] || wide !== missing[1];
          }
          queueMicrotask(() => reportProbe(results));
        }}
      />
    </View>
  );
}

/**
 * Applies the saved appearance before anything shows: renders nothing but its font probe until the
 * first `setTheme`, then `children`. Mount it once, inside the
 * window, around the app's content.
 */
export function AppearanceProvider(props: { children?: JSX.Element }) {
  void startAppearance();
  return (
    // Text and Inputs draw with the platform's font smoothing (NSH's `fontSmoothing: "auto"`, the default), so they match.
    // The regular weight at the user's offset and ligatures off are the defaults every Text inherits down the tree.
    <View class={`flex-1 ${weightClass("regular")} ${NO_LIGATURES_CLASS}`}>
      <FontProbe />
      <If when={appearanceReady()}>{props.children}</If>
    </View>
  );
}