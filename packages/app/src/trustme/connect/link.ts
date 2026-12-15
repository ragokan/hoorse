// The sign-in link the Add a device QR carries: `<scheme>://signin?code=<code>`. The phone's camera opens it in the app, which
// fills the sign-in screen with the code. No UI here: index.ts starts listening at load, so a link that launched the app is kept.
import { signal, UrlScheme } from "nsh";
import { normalizeCode } from "./code";

const SIGN_IN_HOST = "signin";

export function signInLink(scheme: string, code: string): string {
  return `${scheme}://${SIGN_IN_HOST}?code=${encodeURIComponent(code)}`;
}

/** The canonical code a sign-in link carries, or null for any other link. */
export function codeFromLink(url: string, scheme: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== `${scheme}:` || parsed.hostname !== SIGN_IN_HOST) return null;
  const code = parsed.searchParams.get("code");
  return code ? normalizeCode(code) : null;
}

const pending = signal<string | null>(null);

/** The code a link brought and the sign-in screen has not shown yet (tracked). */
export const pendingSignInCode = (): string | null => pending();

export function takePendingSignInCode(): string | null {
  const code = pending();
  if (code !== null) pending.set(null);
  return code;
}

export function offerSignInCode(code: string): void {
  pending.set(code);
}

/** Keeps a code from a link that launched the app, or arrives while it runs. Returns the stop function. */
export function watchSignInLinks(scheme: string): () => void {
  const launch = UrlScheme.url();
  const first = launch ? codeFromLink(launch, scheme) : null;
  if (first) offerSignInCode(first);
  return UrlScheme.on("open", (open) => {
    const code = codeFromLink(open.url, scheme);
    if (code) offerSignInCode(code);
  });
}
