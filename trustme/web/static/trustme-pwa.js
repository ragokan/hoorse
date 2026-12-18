// Trustme's web shell PWA bootstrap (copied to /trustme-pwa.js and loaded from index.html). It runs
// in the page's own realm, after parsing, where Chrome accepts a service worker registration; /sw.js
// receives Web Push and opens the session a notification names. A browser without service workers
// or a failed registration leaves the shell usable.
(() => {
  const ready = (callback) => {
    if (document.readyState === "complete") callback();
    else window.addEventListener("load", callback, { once: true });
  };
  ready(() => {
    if (!("serviceWorker" in navigator)) return;
    // updateViaCache "none": the browser checks /sw.js past its HTTP cache, so a deploy's worker is found at once.
    navigator.serviceWorker
      .register("/sw.js", { scope: "/", updateViaCache: "none" })
      .catch((error) => {
        console.warn("[trustme] the web service worker could not be registered", error);
      });
  });
})();
