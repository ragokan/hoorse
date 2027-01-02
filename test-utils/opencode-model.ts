import { startFakeModel as start } from "hoorse-oc-plugin/test-utils/opencode-model";
import { stopping } from "./closing.js";

/** The plugin's fake model, which `await using` stops. */
export function startFakeModel(...args: Parameters<typeof start>) {
  return stopping(start(...args));
}
