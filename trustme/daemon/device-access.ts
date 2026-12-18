// Sign-in through Cloudflare Access for a native Trustme app. The app shows this path in a web view: Access signs the person in
// on its own page (Google), as it does for the web page, and comes back here. GET answers a small page, only for a household
// identity; inside the app's web view (`window.nsh`) a script asks POST (same origin, the same Access session) for a device
// token and hands the app the answer through `window.nsh.postMessage`: the token, the person and the request's own Access token,
// which the app then sends on the tunnel address (`cf-access-token`) so Access lets its encrypted socket through. The app runs
// that script itself (packages/app/src/trustme/connect/hand-off.ts) and asks for the page with `?handoff=app`: the page then
// carries the ask in `data-trustme-ask` and no script, so no edge proxy can rewrite it; apps from before get the page's own
// script. The device token is the kind `Devices.issue` makes (devices.ts): hashed at rest, revocable in Settings → Devices. `renew`
// (the app already has a device token and only its Access token ran out) answers the Access token and no new device.
import { randomBytes } from "node:crypto";
import type { AccessResult } from "./access";
import { DeviceError, type Devices } from "./devices";

export const ACCESS_SIGN_IN_PATH = "/trustme/device/access";
/** The Access token Cloudflare forwards with every request it let through. */
export const ACCESS_ASSERTION_HEADER = "cf-access-jwt-assertion";
/** What the page posts: a state, a name, a platform and a flag. */
export const ACCESS_BODY_MAX = 1024;
/** The app's random nonce for one sign-in: base64url, 128 bits or more. */
const STATE = /^[A-Za-z0-9_-]{22,128}$/;
const NAME_MAX = 60;
const PLATFORM = /^[a-z]{1,16}$/;
/** `?handoff=app`: the app runs the hand-off itself (packages/app/src/trustme/connect/hand-off.ts). */
const HAND_OFF_PARAM = "handoff";
const HAND_OFF_BY_APP = "app";
const HAND_OFF_ASK_ATTRIBUTE = "data-trustme-ask";

export interface AccessSignIn {
  devices: Devices;
  identify(request: Request): Promise<AccessResult>;
}

/** What the page asked for: the app's state, this device's name and platform, and whether it only renews. */
interface Ask {
  state: string;
  name: string;
  platform: string;
  renew: boolean;
}

// `no-transform`: Cloudflare's Rocket Loader would rewrite the page's script into one this page's CSP refuses to run, and
// the sign-in would stop at its first line (as the shell, http.ts).
const NO_STORE = { "Cache-Control": "no-store, no-transform", "X-Content-Type-Options": "nosniff" };
/** How long the page waits for its POST before it hands the app an error instead. */
const POST_TIMEOUT_MS = 15_000;

function json(status: number, body: unknown): Response {
  return Response.json(body, { status, headers: NO_STORE });
}

function askOf(input: Record<string, unknown>): Ask | undefined {
  const state = typeof input.state === "string" ? input.state : "";
  if (!STATE.test(state)) return undefined;
  const name = typeof input.name === "string" ? input.name.trim().slice(0, NAME_MAX) : "";
  const platform =
    typeof input.platform === "string" && PLATFORM.test(input.platform) ? input.platform : "";
  return { state, name, platform, renew: input.renew === true || input.renew === "1" };
}

/** JSON that can sit in a script element: `<` escaped. */
function scriptJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c");
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

/** The page: a status line, and either the page's own script or the ask the app's hand-off posts. */
function page(status: number, text: string, run: { script?: string; ask?: Ask } = {}): Response {
  const nonce = randomBytes(16).toString("base64");
  const csp = [
    "default-src 'none'",
    `script-src 'nonce-${nonce}'`,
    `style-src 'nonce-${nonce}'`,
    "connect-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
  const style =
    "html{color-scheme:dark}body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;" +
    "background:#151618;color:#eceae6;font:16px/1.5 -apple-system,system-ui,sans-serif;text-align:center;padding:24px;box-sizing:border-box}";
  const html = [
    '<!doctype html><html lang="en"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1"><title>Trustme</title>',
    `<style nonce="${nonce}">${style}</style></head>`,
    `<body><p id="status"${run.ask ? ` ${HAND_OFF_ASK_ATTRIBUTE}="${escapeHtml(JSON.stringify(run.ask))}"` : ""}>${escapeHtml(text)}</p>`,
    run.script ? `<script nonce="${nonce}">${run.script}</script>` : "",
    "</body></html>",
  ].join("");
  return new Response(html, {
    status,
    headers: {
      ...NO_STORE,
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": csp,
      "Referrer-Policy": "no-referrer",
    },
  });
}

/** The page's script: POST the ask, then hand the answer (or why it failed) to the app. */
function handOverScript(ask: Ask): string {
  return `(async () => {
  const ask = ${scriptJson(ask)};
  const status = document.getElementById("status");
  const app = window.nsh;
  if (!app || typeof app.postMessage !== "function") { status.textContent = "Open Trustme on your device to finish signing in."; return; }
  const hand = (message) => app.postMessage(JSON.stringify(Object.assign({ type: "trustme.access", state: ask.state }, message)));
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), ${POST_TIMEOUT_MS});
  try {
    const response = await fetch(${scriptJson(ACCESS_SIGN_IN_PATH)}, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify(ask), signal: abort.signal });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) { status.textContent = body.error || "Trustme could not sign you in."; hand({ error: status.textContent }); return; }
    status.textContent = "Signed in. Opening Trustme…";
    hand(body);
  } catch (error) {
    status.textContent = abort.signal.aborted ? "Trustme took too long to answer. Try again." : "Trustme could not be reached. Try again.";
    hand({ error: status.textContent });
  } finally {
    clearTimeout(timer);
  }
})();`;
}

/** Only the page this daemon served posts here: the same origin, as the browser says it. */
function sameOrigin(request: Request): boolean {
  const host = request.headers.get("host") ?? new URL(request.url).host;
  if (request.headers.get("origin") !== `https://${host}`) return false;
  const site = request.headers.get("sec-fetch-site");
  return site === null || site === "same-origin";
}

async function readLimited(request: Request): Promise<string | undefined> {
  if (Number(request.headers.get("content-length") ?? "0") > ACCESS_BODY_MAX) return undefined;
  const text = await request.text();
  return new TextEncoder().encode(text).byteLength > ACCESS_BODY_MAX ? undefined : text;
}

async function readAsk(request: Request): Promise<Ask | Response> {
  const text = await readLimited(request);
  if (text === undefined) return json(413, { error: "Too large" });
  let input: unknown;
  try {
    input = JSON.parse(text);
  } catch {
    return json(400, { error: "Invalid JSON" });
  }
  const ask =
    typeof input === "object" && input !== null
      ? askOf(input as Record<string, unknown>)
      : undefined;
  return ask ?? json(400, { error: "This sign-in is not complete. Try again." });
}

async function servePost(request: Request, options: AccessSignIn): Promise<Response> {
  if (!(request.headers.get("content-type") ?? "").includes("application/json"))
    return json(415, { error: "Send JSON" });
  if (!sameOrigin(request)) return json(403, { error: "Sign in from the Trustme page" });
  const who = await options.identify(request);
  if ("refused" in who) return json(403, { error: "This account is not part of this Trustme" });
  const ask = await readAsk(request);
  if (ask instanceof Response) return ask;
  const answer = {
    state: ask.state,
    person: who.person.id,
    accessToken: request.headers.get(ACCESS_ASSERTION_HEADER) ?? "",
  };
  if (ask.renew) return json(200, answer);
  try {
    const { token } = options.devices.issue(who.person.id, {
      name: ask.name,
      platform: ask.platform,
    });
    return json(200, { ...answer, token });
  } catch (error) {
    if (error instanceof DeviceError) return json(error.status, { error: error.message });
    throw error;
  }
}

/** GET: the page that finishes a sign-in in the app's web view. POST: its device token. Both need an Access identity. */
export async function serveAccessSignIn(
  request: Request,
  options: AccessSignIn,
): Promise<Response> {
  if (request.method === "POST") return servePost(request, options);
  if (request.method !== "GET")
    return new Response("Use GET or POST", {
      status: 405,
      headers: { ...NO_STORE, Allow: "GET, POST" },
    });
  const query = new URL(request.url).searchParams;
  const ask = askOf(Object.fromEntries(query));
  if (!ask) return page(400, "This sign-in link is not complete. Close it and try again.");
  const who = await options.identify(request);
  if ("refused" in who) return page(403, "This account is not part of this Trustme.");
  const text = `Signing in as ${who.person.name}…`;
  return query.get(HAND_OFF_PARAM) === HAND_OFF_BY_APP
    ? page(200, text, { ask })
    : page(200, text, { script: handOverScript(ask) });
}
