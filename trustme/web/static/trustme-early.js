// Trustme's web shell, started as the page parses (copied to /trustme-early.<hash>.js, loaded async from index.html).
// It asks for /trustme/bootstrap.json now; the app, in the realm the player creates once the 10 MB runtime and the first
// chunks have arrived, takes this response instead of asking then (packages/app/src/trustme/web/bootstrap.ts). Without
// it, or after a failed read, the app asks for itself.
//
// The page may be the one the service worker kept (sw.js). When Access sends a signed-out person to sign in, the read is
// redirected: the kept page goes and the page loads again from the network, which takes them there, and the app never
// starts on what the device kept. Once a minute at most, so a read that keeps being redirected can't reload forever.
(() => {
  const AGAIN_KEY = "trustme:signin-reload";
  const read = fetch("/trustme/bootstrap.json", {
    credentials: "same-origin",
    headers: { accept: "application/json" },
    redirect: "manual",
  }).then((response) => {
    if (response.type !== "opaqueredirect") return response;
    let last = 0;
    try {
      last = Number(sessionStorage.getItem(AGAIN_KEY)) || 0;
      if (Date.now() - last < 60_000) return response;
      sessionStorage.setItem(AGAIN_KEY, String(Date.now()));
    } catch {
      return response;
    }
    const again = () => location.reload();
    const dropped =
      typeof caches === "undefined" ? Promise.resolve() : caches.delete("trustme-page-v1");
    dropped.then(again, again);
    return new Promise(() => {});
  });
  // The app may never take it; a failure is the app's to see on its own read.
  read.catch(() => {});
  window.__trustmeBootstrap = read;
})();
