// The harness app. It runs the nshms' checks where it runs, shows them, and reports them in Storage
// for device.test.ts to read with `app.storage()`. A signed package of it (its own id) shows on a
// real device whether the Keychain works there. With `nsh test --target ios|android` the test file
// itself runs on the Mac and only the apps it opens run on the device's development host, the one
// built with native/hoorse-crypto and native/hoorse-secure-store.
//
//   harness.crypto  JSON: the known-answer check's verdict and the native speeds
//   harness.secure  JSON: the secure store's round trip, why it was skipped, or its error
//   harness.done    "1" once both are written; harness.error holds what threw
import { mount, platform, signal, Storage, Text, View } from "nsh";
import { HoorseCrypto } from "hoorse-crypto";
import { HoorseSecureStore } from "hoorse-secure-store";
import { failedE2eeKnownAnswer } from "../../../client/src/e2ee/known-answers";
import { checkNativeE2eeCrypto } from "../../src/core/native/e2ee-primitives";
import { AEAD_RUNS, aeadSpeed, x25519Ms } from "./speed";

/** Lets NSH's watchdog see the app return between measurements (it stops one call after 2 s). */
const yieldToHost = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

async function checkCrypto() {
  const knownAnswer = failedE2eeKnownAnswer(HoorseCrypto);
  const lines: string[] = [];
  const selected = checkNativeE2eeCrypto(HoorseCrypto, (line) => lines.push(line)) === HoorseCrypto;
  const key = new Uint8Array(32).fill(7);
  const nonce = new Uint8Array(12);
  const sealed = HoorseCrypto.chacha20Poly1305Seal(key, nonce, new Uint8Array(0), new Uint8Array([1, 2, 3]));
  sealed[0] = sealed[0]! ^ 1;
  let forgedRefused = false;
  try {
    HoorseCrypto.chacha20Poly1305Open(key, nonce, new Uint8Array(0), sealed);
  } catch {
    forgedRefused = true;
  }
  const speeds: Record<string, number> = {};
  for (const [name, bytes, rounds] of AEAD_RUNS) {
    await yieldToHost();
    speeds[`native${name}`] = aeadSpeed(HoorseCrypto, bytes, rounds);
  }
  await yieldToHost();
  speeds.nativeX25519Ms = x25519Ms(HoorseCrypto, 200);
  return { knownAnswer, selected, log: lines, forgedRefused, speeds };
}

async function checkSecureStore() {
  const backend = HoorseSecureStore.backend();
  const builtFor = HoorseSecureStore.builtFor();
  // The Mac's headless runner plays iOS, but its module is the Mac's: that would be the owner's
  // login keychain. Only a build for the device itself runs the round trip.
  if (builtFor !== "ios" && builtFor !== "android") return { backend, builtFor, skipped: true };
  const service = "hoorse-nsh.harness";
  const steps: string[] = [];
  const expect = (what: string, actual: unknown, wanted: unknown) => {
    if (actual !== wanted) throw new Error(`${what}: ${JSON.stringify(actual)}, wanted ${JSON.stringify(wanted)}`);
    steps.push(what);
  };
  try {
    await roundTrip(service, steps, expect);
  } catch (error) {
    return { backend, builtFor, skipped: false, steps, error: String(error) };
  }
  return { backend, builtFor, skipped: false, steps };
}

async function roundTrip(service: string, steps: string[], expect: (what: string, actual: unknown, wanted: unknown) => void) {
  await HoorseSecureStore.delete(service, "a");
  await HoorseSecureStore.delete(service, "b");
  expect("missing reads null", await HoorseSecureStore.get(service, "a"), null);
  const value = JSON.stringify({ "studio.tail.ts.net:4096": "tok_é", "routes:KEY": "pcr1.x" });
  await HoorseSecureStore.set(service, "a", value);
  await HoorseSecureStore.set(service, "b", "other");
  expect("kept", await HoorseSecureStore.get(service, "a"), value);
  await HoorseSecureStore.set(service, "a", "replaced");
  expect("replaced", await HoorseSecureStore.get(service, "a"), "replaced");
  expect("the other kept", await HoorseSecureStore.get(service, "b"), "other");
  await HoorseSecureStore.delete(service, "a");
  expect("removed", await HoorseSecureStore.get(service, "a"), null);
  await HoorseSecureStore.delete(service, "a");
  steps.push("removing twice is fine");
  await HoorseSecureStore.delete(service, "b");
}

const lines = signal<string[]>([`hoorse native harness on ${platform.os}: running…`]);
const show = (line: string) => lines.update((all) => [...all, line]);

async function run() {
  await Storage.setItem("harness.platform", platform.os);
  try {
    const crypto = await checkCrypto();
    await Storage.setItem("harness.crypto", JSON.stringify(crypto));
    const s = crypto.speeds;
    show(`crypto: known answers ${crypto.knownAnswer === null ? "pass" : `FAIL (${crypto.knownAnswer})`}, forged tag ${crypto.forgedRefused ? "refused" : "ACCEPTED"}`);
    show(`ChaCha20-Poly1305: ${s.native1KiB!.toFixed(1)} MiB/s in 1 KiB records, ${s.native64KiB!.toFixed(1)} MiB/s in 64 KiB`);
    show(`X25519: ${s.nativeX25519Ms!.toFixed(3)} ms`);
  } catch (error) {
    await Storage.setItem("harness.error", `crypto: ${String(error)}`);
    show(`crypto: ERROR ${String(error)}`);
  }
  try {
    const secure = await checkSecureStore();
    await Storage.setItem("harness.secure", JSON.stringify(secure));
    const outcome = secure.skipped
      ? "round trip skipped (not a device build)"
      : secure.error
        ? `round trip FAILED: ${secure.error}`
        : `round trip passed (${secure.steps!.length} steps)`;
    show(`secure store (${secure.backend}, built for ${secure.builtFor}): ${outcome}`);
  } catch (error) {
    await Storage.setItem("harness.error", `secure store: ${String(error)}`);
    show(`secure store: ERROR ${String(error)}`);
  }
  await Storage.setItem("harness.done", "1");
  show("done");
}

void run();

mount(() => (
  <View style={{ padding: 24, paddingTop: 64, gap: 8 }}>
    <Text>{lines().join("\n")}</Text>
  </View>
));