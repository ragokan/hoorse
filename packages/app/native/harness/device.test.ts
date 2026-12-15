// The nshms on the device: opens the harness app (App.tsx) there and reads what it reports.
//
//   cd native/harness && ../../scripts/device-test.sh ios device.test.ts       # the headless iPad simulator
//   cd native/harness && ../../scripts/device-test.sh android device.test.ts   # the headless Android emulator
//
// With --target the test runs on the Mac and only the app runs on the device, so this file imports no
// nshm. Headless (`nsh test device.test.ts`) the app runs in the Mac's runner: the crypto checks run,
// and the secure store's round trip is skipped (it would use the owner's login keychain).
import { expect, open, test } from "nsh/test";

test("hoorse-crypto and hoorse-secure-store where the app runs", async () => {
  const app = await open("./App.tsx");
  await app.waitUntil(() => app.storage()["harness.done"] === "1", { timeout: 90_000 });
  const storage = app.storage();
  const platform = storage["harness.platform"];
  expect(storage["harness.error"]).toBe(undefined);
  const crypto = JSON.parse(storage["harness.crypto"]!);
  expect(crypto.knownAnswer).toBe(null);
  expect(crypto.selected).toBe(true);
  expect(crypto.forgedRefused).toBe(true);
  const s = crypto.speeds;
  console.log(
    `[e2ee speed] ${platform}: chacha20-poly1305 ${s.native1KiB.toFixed(1)} MiB/s (1 KiB records), ${s.native64KiB.toFixed(1)} MiB/s (64 KiB); x25519 ${s.nativeX25519Ms.toFixed(3)} ms`,
  );
  expect(s.native64KiB).toBeGreaterThan(0);

  const secure = JSON.parse(storage["harness.secure"]!);
  const outcome = secure.skipped ? "round trip skipped" : secure.error ? `round trip failed: ${secure.error}` : `round trip: ${secure.steps.join(", ")}`;
  console.log(`[secure-store] ${platform}: backend ${secure.backend}, built for ${secure.builtFor}, ${outcome}`);
  if (secure.builtFor === "ios") {
    expect(secure.backend).toBe("keychain");
    // NSH's development hosts carry no entitlements (cli.md, nsh add: "all but the entitlements"), so
    // the simulator's Keychain refuses them; only a signed package has one. Anything else fails.
    if (secure.error) expect(secure.error).toContain("-34018");
    else expect(secure.steps).toContain("removed");
  }
  if (secure.builtFor === "android") {
    expect(secure.backend).toBe("android-keystore");
    expect(secure.error).toBe(undefined);
    expect(secure.steps).toContain("removed");
  }
  app.dispose();
});