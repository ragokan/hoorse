/**
 * NSH rejects headless window options (`width`, `height`, `platform`) on a device run (`--target ios|android`).
 * Its wording changed between releases ("UNSUPPORTED" in one, "`width` is unsupported on --target android" in
 * 0.10, code ERR_NSH_TEST_UNSUPPORTED), so a test that falls back to the device's own screen matches on any of
 * them instead of one message.
 */
export function isDeviceOptionRejection(error: unknown): boolean {
  return /ERR_NSH_TEST_UNSUPPORTED|UNSUPPORTED|`[^`\n]+` is unsupported on --target /.test(String(error));
}
