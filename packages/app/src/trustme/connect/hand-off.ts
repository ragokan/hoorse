// The sign-in hand-off the app runs itself in the server's sign-in page (trustme/daemon/device-access.ts): the web view injects
// it once the page has loaded, so nothing between the server and the app (Cloudflare's Rocket Loader once rewrote the page's own
// script into one its CSP refused) can rewrite or block it. The app asks for that page with `?handoff=app`, and the server then
// sends the ask in `data-trustme-ask` and no script. A server from before sends its own script and no ask: this one then does
// nothing, so a sign-in posts once either way. No imports: the daemon's tests run this same script against the real page.

export const HAND_OFF_PARAM = "handoff";
export const HAND_OFF_BY_APP = "app";
/** The attribute on the page's status line that carries the ask, as the server wrote it: what the hand-off posts. */
export const HAND_OFF_ASK_ATTRIBUTE = "data-trustme-ask";
/** How long the hand-off waits for its POST before it hands the app an error instead (as the page's own script). */
export const HAND_OFF_POST_TIMEOUT_MS = 15_000;

/**
 * The script: on the server's sign-in page (`origin` + `path`) that carries an ask, POST it (same origin, the same Access session)
 * and hand the answer, or why it failed, to the app as a `messageType` message. Anywhere else (Access's and Google's pages, a
 * page from before) it does nothing; a second load event on the same page (Android can send two) posts nothing more.
 */
export function handOffScript(origin: string, path: string, messageType: string): string {
  const text = JSON.stringify;
  return `(async () => {
  if (location.origin !== ${text(origin)} || location.pathname !== ${text(path)} || window.__trustmeHandOff) return;
  const status = document.getElementById("status");
  const raw = status && status.getAttribute(${text(HAND_OFF_ASK_ATTRIBUTE)});
  const app = window.nsh;
  if (!raw || !app || typeof app.postMessage !== "function") return;
  window.__trustmeHandOff = true;
  const state = JSON.parse(raw).state;
  const hand = (message) => app.postMessage(JSON.stringify(Object.assign({ type: ${text(messageType)}, state }, message)));
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), ${HAND_OFF_POST_TIMEOUT_MS});
  try {
    const response = await fetch(${text(path)}, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: raw, signal: abort.signal });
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