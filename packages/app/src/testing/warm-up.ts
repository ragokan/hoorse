import { open, type OpenOptions } from "nsh/test";
import { isDeviceOptionRejection } from "./device-options";

/**
 * Opens `entry` once before the file's tests run, so its cold start (bundling the entry, its bytecode and the
 * fixture host's first start) is paid outside the runner's 30 s test limit. Test modules load outside the test
 * clock; the sweep still bounds the whole file (240 s).
 *
 * Await it at the top level, before the first test, with the options that test opens the entry with. A device run
 * (`--target ios|android`) rejects headless width/height/platform as unsupported: skip the warm-up there, as the
 * file's own device launcher does. Any other failure (a broken bundle) still fails the file at load.
 */
export async function warmUp(entry: string, options?: OpenOptions | null): Promise<void> {
  try {
    const app = await open(entry, options);
    app.dispose();
  } catch (error) {
    // NSH's device-option rejection: e.g. `width` is unsupported on --target ios (ERR_NSH_TEST_UNSUPPORTED).
    if (isDeviceOptionRejection(error)) return;
    throw error;
  }
}