// hoorse-secure-store, headless on the Mac: only its names. The Keychain round trip runs on the iPad
// simulator and the Keystore's on the Android emulator, inside the harness app (device.test.ts), and
// never on the Mac, where it would write to the owner's login keychain.
import { describe, expect, test } from "nsh/test";
import { HoorseSecureStore } from "hoorse-secure-store";

describe("hoorse-secure-store", () => {
  test("names the backend of the system it was built for", () => {
    const builtFor = HoorseSecureStore.builtFor();
    const expected =
      builtFor === "android" ? "android-keystore" : builtFor === "ios" || builtFor === "macos" ? "keychain" : "none";
    expect(HoorseSecureStore.backend()).toBe(expected);
  });
});