// Sign-in through Cloudflare Access (the daemon's side: trustme/daemon/device-access.ts). The signed-out app shows the server's
// sign-in page in a web view; Access puts its own sign-in (Google) in front of it, as it does for the web page. Back on the
// server, the app's own script in the page (hand-off.ts) asks the daemon for this device's token and hands it over with
// `window.nsh.postMessage`, together with the person's Access token, which the app sends on the server's TLS address so Access
// lets the encrypted socket through. The tailnet address needs the device token only.
import type { BuiltInHost } from "../../core/hosts/registry";
import type { RouteHeaders } from "../../core/hosts/routes";
import { HAND_OFF_BY_APP, HAND_OFF_PARAM } from "./hand-off";
import type { TrustmeServer, TrustmeServerRoute } from "./types";

export const ACCESS_SIGN_IN_PATH = "/trustme/device/access";
/** The header Access reads its token from on a request that isn't a browser's (no cookie). */
export const ACCESS_TOKEN_HEADER = "cf-access-token";
/**
 * The pages the sign-in web view may show besides the server: Cloudflare Access's sign-in and Google's, which Access sends
 * the person to. The Trustme build grants the same hosts (scripts/channel.mjs `webviewHosts`).
 */
export const SIGN_IN_HOSTS: readonly string[] = ["*.cloudflareaccess.com", "accounts.google.com", "*.google.com", "*.gstatic.com", "accounts.youtube.com"];
export const ACCESS_MESSAGE_TYPE = "trustme.access";

/**
 * The user agent of the platform's own browser. Google refuses its sign-in in an embedded web view, which it tells by the
 * web view's own user agent; the sign-in page is the same one the browser shows.
 */
const BROWSER_USER_AGENTS: Record<string, string> = {
  macos: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15",
  ios: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1",
  android: "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36",
};

export function browserUserAgent(os: string): string | undefined {
  return BROWSER_USER_AGENTS[os];
}

/** The server's address behind Access (TLS), or null when the build names none. */
export function accessRoute(server: TrustmeServer): TrustmeServerRoute | null {
  return server.routes.find((route) => route.useTls) ?? null;
}

function hostOf(endpoint: string): string {
  return endpoint.replace(/:\d+$/, "");
}

/** `https://host` (the port only when it isn't 443): the origin the sign-in page is on. */
export function accessOrigin(route: TrustmeServerRoute): string {
  return route.endpoint.endsWith(":443") ? `https://${hostOf(route.endpoint)}` : `https://${route.endpoint}`;
}

/** Every host the sign-in web view may show: the server's, then Access's and Google's. */
export function signInHosts(route: TrustmeServerRoute): string[] {
  return [hostOf(route.endpoint), ...SIGN_IN_HOSTS];
}

/** A new random state for one sign-in: the page echoes it, and only a reply that carries it is taken. */
export function newSignInState(): string {
  return `${crypto.randomUUID()}${crypto.randomUUID()}`.replace(/-/g, "");
}

export interface SignInAsk {
  state: string;
  /** What the person's device list calls this device. */
  name: string;
  platform: string;
  /** The device has its token already; only its Access token is renewed. */
  renew?: boolean;
}

export function accessSignInUrl(route: TrustmeServerRoute, ask: SignInAsk): string {
  const query = new URLSearchParams({ state: ask.state, name: ask.name, platform: ask.platform, [HAND_OFF_PARAM]: HAND_OFF_BY_APP });
  if (ask.renew) query.set("renew", "1");
  return `${accessOrigin(route)}${ACCESS_SIGN_IN_PATH}?${query.toString()}`;
}

/** Google's pages that refuse to sign the person in here: "this browser or app may not be secure", or an embedded web view. */
const GOOGLE_REFUSALS = /\/(signin\/rejected|deniedsigninrejected|signin\/oauth\/error)(\/|$)/;

/** Whether the web view shows Google refusing the sign-in, where the email code still signs the person in. */
export function googleRefusedSignIn(url: string): boolean {
  if (!URL.canParse(url)) return false;
  const page = new URL(url);
  return page.hostname === "accounts.google.com" && GOOGLE_REFUSALS.test(page.pathname);
}

export type AccessReply = { token?: string; accessToken: string; person: string } | { error: string };

function field(value: unknown, key: string): unknown {
  return value && typeof value === "object" ? Reflect.get(value, key) : undefined;
}

/**
 * The sign-in page's message, when it is the answer to this sign-in (`state`), from the server's own page (`pageUrl`, where the
 * web view is): a token (none when renewing) and an Access token, or the page's reason it failed. Anything else is null.
 */
export function readAccessReply(data: string, state: string, pageUrl: string | null, origin: string): AccessReply | null {
  if (!pageUrl || !pageUrl.startsWith(`${origin}/`)) return null;
  let message: unknown;
  try {
    message = JSON.parse(data);
  } catch {
    return null;
  }
  if (field(message, "type") !== ACCESS_MESSAGE_TYPE || field(message, "state") !== state) return null;
  const error = field(message, "error");
  if (typeof error === "string") return { error: error || "Trustme could not sign you in." };
  const token = field(message, "token");
  const accessToken = field(message, "accessToken");
  const person = field(message, "person");
  if (typeof accessToken !== "string" || !accessToken || typeof person !== "string" || !person) return null;
  if (token !== undefined && (typeof token !== "string" || !token)) return null;
  return { ...(typeof token === "string" ? { token } : {}), accessToken, person };
}

/** The claims of an Access token this app reads: when it ends and whom it was issued to. Null for a token that isn't a JWT. */
function accessClaims(token: string): Record<string, unknown> | null {
  const payload = token.split(".")[1];
  if (!payload) return null;
  try {
    const claims: unknown = JSON.parse(atob(payload.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(payload.length / 4) * 4, "=")));
    return claims && typeof claims === "object" ? (claims as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** When the Access token ends (ms since the epoch, its `exp`), or null when it doesn't say. */
export function accessTokenExpiry(token: string): number | null {
  const exp = accessClaims(token)?.exp;
  return typeof exp === "number" && Number.isFinite(exp) ? exp * 1000 : null;
}

/** The email the Access token was issued to, or null when it carries none. */
export function accessTokenEmail(token: string): string | null {
  const email = accessClaims(token)?.email;
  return typeof email === "string" && email ? email : null;
}

/** The Access token a saved host carries on its TLS address, or null. */
export function accessTokenOf(entry: { routeHeaders?: RouteHeaders } | undefined): string | null {
  for (const headers of Object.values(entry?.routeHeaders ?? {})) {
    const token = headers[ACCESS_TOKEN_HEADER];
    if (token) return token;
  }
  return null;
}

/** Why a renewed Access token can't be taken: it was issued to another account than the device's. */
export function renewalRefusal(email: string | null, accessToken: string): string | null {
  const next = accessTokenEmail(accessToken);
  if (!email || !next || next.toLowerCase() === email.toLowerCase()) return null;
  return `Sign in as ${email}, the account this device belongs to.`;
}

const DAY_MS = 24 * 3_600_000;
/** From this long before its Access token ends, the device asks to sign in again (Settings → Devices). */
export const ACCESS_RENEW_WINDOW_MS = 3 * DAY_MS;

/** Where a device's Access sign-in stands: the days it has left (0 once it ended) and whether to sign in again now. */
export interface AccessStanding {
  endsAt: number;
  daysLeft: number;
  ended: boolean;
  renewSoon: boolean;
}

export function accessStanding(token: string | null, now: number): AccessStanding | null {
  const endsAt = token ? accessTokenExpiry(token) : null;
  if (endsAt === null) return null;
  const ended = endsAt <= now;
  return { endsAt, daysLeft: ended ? 0 : Math.ceil((endsAt - now) / DAY_MS), ended, renewSoon: endsAt - now <= ACCESS_RENEW_WINDOW_MS };
}

/** The route headers that carry `accessToken` on the host's TLS addresses (an address without TLS never carries one). */
export function accessRouteHeaders(host: BuiltInHost, accessToken: string): RouteHeaders {
  const headers: Record<string, Record<string, string>> = {};
  for (const route of host.routes) if (route.type === "directTcp" && route.useTls) headers[route.id] = { [ACCESS_TOKEN_HEADER]: accessToken };
  return headers;
}