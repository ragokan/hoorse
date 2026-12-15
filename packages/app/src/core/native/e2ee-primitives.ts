// The encrypted routes' X25519 and ChaCha20-Poly1305. iOS and Android pass the platform's
// crypto and noble is the fallback. Hoorse nsh has no fallback (the owner's choice): the
// `hoorse-crypto` nshm (native/hoorse-crypto: x25519-dalek and RustCrypto's ChaCha20-Poly1305) is
// the only implementation, on macOS, iOS and Android. The app hands it over at launch with
// `useNativeE2eeCrypto(HoorseCrypto)`; NSH has no `requireOptionalNativeModule`.
//
// The module is checked against the known answers (`failedE2eeKnownAnswer`) on its first use, once.
// Without one (the web build, which links no nshm, and tests that don't hand it over) or with one
// that fails, every encrypted route fails with `E2eeUnavailableError`, which says why, and one
// `[e2ee]` line names the reason. Core's encrypted routes (src/core/hosts/routes.ts) share this one
// check; hosts/e2ee.ts re-exports it.
import { failedE2eeKnownAnswer, type E2eePrimitives } from "../client/e2ee";

/** What a native crypto module gives: the four primitives, and what serves them. */
export interface NativeE2eeCrypto extends E2eePrimitives {
  /** What serves the calls (`hoorse-crypto`: RustCrypto), for the `[e2ee]` line. */
  providerName(): string;
}

/**
 * Why this device can't run encrypted routes:
 * there is no JavaScript crypto to fall back to, and the native module is missing (the web build)
 * or gave a wrong known answer (`failedE2eeKnownAnswer`).
 */
export type E2eeUnavailableReason = "module_missing" | "known_answer_failed";

const UNAVAILABLE_MESSAGES: Record<E2eeUnavailableReason, string> = {
  module_missing: "This app has no device encryption module, so encrypted addresses can't connect.",
  known_answer_failed: "This device's encryption failed its self-check, so encrypted addresses can't connect.",
};

/**
 * Thrown for an encrypted route this device can't dial. The text is fixed: it carries no key,
 * plaintext or exception text, so it can go to the connection status.
 */
export class E2eeUnavailableError extends Error {
  constructor(
    readonly reason: E2eeUnavailableReason,
    /** The known answer it got wrong (a fixed check name), when `reason` is "known_answer_failed". */
    readonly check: string | null = null,
  ) {
    super(UNAVAILABLE_MESSAGES[reason]);
    this.name = "E2eeUnavailableError";
  }
}

let native: NativeE2eeCrypto | null = null;
let checked: E2eePrimitives | E2eeUnavailableError | null = null;

/** Hands over the native module; the next encrypted route checks it. `null` takes it back. */
export function useNativeE2eeCrypto(module: NativeE2eeCrypto | null): void {
  native = module;
  checked = null;
}

/**
 * The encrypted routes' primitives: the native module once it gave every known answer. Throws
 * `E2eeUnavailableError` without one or when it failed. Checked once per module handed over.
 */
export function platformE2eePrimitives(): E2eePrimitives {
  checked ??= checkOrError(native);
  if (checked instanceof E2eeUnavailableError) throw checked;
  return checked;
}

/**
 * Why this device can't dial encrypted routes, or null when it can: Settings shows it beside each
 * encrypted address. The first call runs the native module's check, as the first encrypted route
 * would.
 */
export function e2eeUnavailableIssue(): string | null {
  const result = e2eePrimitivesOrError();
  return result instanceof E2eeUnavailableError ? result.message : null;
}

/** `get()`'s primitives, or the `E2eeUnavailableError` it throws, as a value (route planning). */
export function e2eePrimitivesOrError(
  get: () => E2eePrimitives = platformE2eePrimitives,
): E2eePrimitives | E2eeUnavailableError {
  try {
    return get();
  } catch (error) {
    if (error instanceof E2eeUnavailableError) return error;
    throw error;
  }
}

/**
 * `module` when it gives every known answer; throws `E2eeUnavailableError` otherwise. One `[e2ee]`
 * line says which. Neither line carries a key, plaintext or exception text.
 */
export function checkNativeE2eeCrypto(
  module: NativeE2eeCrypto | null | undefined,
  log: (line: string) => void = (line) => console.info(line),
): E2eePrimitives {
  const result = checkOrError(module, log);
  if (result instanceof E2eeUnavailableError) throw result;
  return result;
}

function checkOrError(
  module: NativeE2eeCrypto | null | undefined,
  log: (line: string) => void = (line) => console.info(line),
): E2eePrimitives | E2eeUnavailableError {
  if (!module) {
    log("[e2ee] encrypted routes are unavailable: this build has no native crypto module");
    return new E2eeUnavailableError("module_missing");
  }
  let failed: string | null;
  try {
    failed = failedE2eeKnownAnswer(module);
  } catch {
    failed = "unexpected failure";
  }
  // Read after the check, so it names the provider that just served it.
  const provider = providerName(module);
  if (failed !== null) {
    log(`[e2ee] encrypted routes are off: ${provider} failed "${failed}"`);
    return new E2eeUnavailableError("known_answer_failed", failed);
  }
  log(`[e2ee] encrypted routes use native crypto (${provider})`);
  return module;
}

/** The module's provider name, or a fixed stand-in for anything that is not a plain name. */
function providerName(module: NativeE2eeCrypto): string {
  try {
    const name: unknown = module.providerName();
    if (typeof name === "string" && /^[\w .,:;()/-]{1,120}$/.test(name)) return name;
  } catch {
    // A module without the function, or one that throws: its text goes nowhere.
  }
  return "unnamed provider";
}