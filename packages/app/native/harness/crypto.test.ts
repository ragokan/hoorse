// hoorse-crypto in NSH: the known-answer check the app runs on first use, a forged tag, and its
// speed in this runtime. Headless on the Mac; `scripts/device-test.sh ios|android device.test.ts`
// runs the same checks inside the harness app on the simulator and the emulator.
import { describe, expect, test } from "nsh/test";
import { platform } from "nsh";
import { HoorseCrypto } from "hoorse-crypto";
import { failedE2eeKnownAnswer } from "../../../client/src/e2ee/known-answers";
import { checkNativeE2eeCrypto } from "../../src/core/native/e2ee-primitives";
import { AEAD_RUNS, aeadSpeed, x25519Ms } from "./speed";

describe("hoorse-crypto", () => {
  test("gives every known answer, so the app's check takes it", () => {
    expect(failedE2eeKnownAnswer(HoorseCrypto)).toBe(null);
    const lines: string[] = [];
    expect(checkNativeE2eeCrypto(HoorseCrypto, (line) => lines.push(line))).toBe(HoorseCrypto);
    expect(lines).toEqual(["[e2ee] encrypted routes use native crypto (RustCrypto (x25519-dalek 3, chacha20poly1305 0.11))"]);
  });

  test("throws for a forged tag and wrong lengths, and leaves its inputs alone", () => {
    const key = new Uint8Array(32).fill(7);
    const nonce = new Uint8Array(12);
    const sealed = HoorseCrypto.chacha20Poly1305Seal(key, nonce, new Uint8Array(0), new Uint8Array([1, 2, 3]));
    expect(sealed.byteLength).toBe(19);
    sealed[0] = sealed[0]! ^ 1;
    expect(() => HoorseCrypto.chacha20Poly1305Open(key, nonce, new Uint8Array(0), sealed)).toThrow();
    expect(() => HoorseCrypto.x25519PublicKey(new Uint8Array(31))).toThrow();
    expect(key.every((byte) => byte === 7)).toBe(true);
  });

  test("speed in this runtime", () => {
    const report = AEAD_RUNS.map(([, bytes, rounds]) => `${aeadSpeed(HoorseCrypto, bytes, rounds).toFixed(1)} MiB/s in ${bytes / 1024} KiB records`);
    const x25519 = x25519Ms(HoorseCrypto, 200);
    console.log(`[e2ee speed] ${platform.os}: chacha20-poly1305 ${report.join(", ")}; x25519 ${x25519.toFixed(3)} ms`);
    expect(x25519).toBeGreaterThan(0);
  });
});