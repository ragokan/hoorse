// iOS Low Data Mode on the current network, or Android Data Saver: no reads the app makes on its own.
// NSH's `network()` reports it as `constrained`. A link that is only `expensive` (cellular, a hotspot)
// doesn't count: the user hasn't asked to save data there. The desktop and web builds read false.
import { effect, network } from "nsh";
import { isNative } from "../../app/platform/form-factor";

/** Whether to skip background reads (preloads) now. Tracked: reads `network()`. */
export function reducedData(native: boolean = isNative): boolean {
  if (!native) return false;
  try {
    return network().constrained === true;
  } catch {
    return false;
  }
}

const reducedListeners = new Set<() => void>();
let watching = false;

/**
 * Calls `listener` when `reducedData()` may have changed. NSH's `network()` is reactive, so one effect,
 * made by the first listener, runs again when the route or Low Data Mode changes. Returns its stop.
 */
export function onReducedDataChange(listener: () => void, native: boolean = isNative): () => void {
  if (!native) return () => {};
  reducedListeners.add(listener);
  if (!watching) {
    watching = true;
    let first = true;
    effect(() => {
      reducedData(true); // Tracked (the first listener passed `native`): the effect runs again when `network()` changes.
      if (first) {
        first = false;
        return;
      }
      for (const each of [...reducedListeners]) each();
    });
  }
  return () => void reducedListeners.delete(listener);
}
