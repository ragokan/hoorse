// Trustme's browser build has no hoorse-crypto nshm: encrypted routes use the shared JavaScript
// primitives (packages/client/src/e2ee/noble-primitives.ts), loaded only by this Trustme-only module
// when the shell runs in a browser. Native Trustme builds keep using hoorse-crypto.
import { useNativeE2eeCrypto, type NativeE2eeCrypto } from "../../core/native/e2ee-primitives";
import { nobleE2eePrimitives } from "../../../../client/src/e2ee/noble-primitives.js";

/** The web shell's E2EE provider: pure-JS X25519 + ChaCha20-Poly1305 (checked by the known answers on first use). */
export const webE2eeCrypto: NativeE2eeCrypto = {
  ...nobleE2eePrimitives,
  providerName: () => "noble (web)",
};

/** Hands the shared encrypted-route code the browser's primitives (App.tsx, before any host connects). */
export function installWebE2ee(): void {
  useNativeE2eeCrypto(webE2eeCrypto);
}
