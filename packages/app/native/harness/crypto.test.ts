// hoorse-crypto in NSH: the known-answer check the app runs on first use and a forged tag. Headless on the Mac;
// `scripts/device-test.sh ios|android device.test.ts` runs the same checks inside the harness app on the simulator and the
// emulator.
import { describe, expect, test } from "nsh/test";
import { HoorseCrypto } from "hoorse-crypto";
import { failedE2eeKnownAnswer } from "../../../client/src/e2ee/known-answers";
import { checkNativeE2eeCrypto } from "../../src/core/native/e2ee-primitives";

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
});