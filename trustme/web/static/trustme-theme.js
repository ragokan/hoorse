// Trustme's web shell: the page colour before the app paints (copied to /trustme-theme.js and loaded in <head>). The page's
// own CSS and the manifest carry Trustme Dark's colours, so a person who chose Trustme Light would see them flash while the
// app loads. NSH's Storage keeps the app settings in localStorage under the app's own prefix; this reads the saved theme
// and paints the page, and the browser's bars (theme-color), in Trustme Light's background (packages/app/src/trustme/index.ts).
// The app repaints the bars when a theme is chosen (src/trustme/web/page-color.tsx). The CSP allows inline styles only.
(() => {
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key || !key.endsWith("@hoorse:app-settings")) continue;
      if (JSON.parse(localStorage.getItem(key) || "{}").theme !== "trustmeLight") return;
      const style = document.createElement("style");
      style.textContent =
        "html, body { background: #fbfaf8 !important; color: #1b1c1e !important; }";
      document.head.appendChild(style);
      document.querySelector('meta[name="color-scheme"]')?.setAttribute("content", "light");
      document.querySelector('meta[name="theme-color"]')?.setAttribute("content", "#fbfaf8");
      return;
    }
  } catch {
    // No storage (a private window) or unreadable settings: the page stays dark until the app paints.
  }
})();
