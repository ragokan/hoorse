// The image viewer's toolbar on the real targets: frames for the lightbox toolbar over a fixture image (a
// two-image gallery on its second page, so Previous, Save/Share and Close sit beside the zoom controls), and the
// control sizes the platform lays out. Saved to artifacts/mobile/<platform>/lightbox-toolbar.png.
//   scripts/device-test.sh android src/ui/controls/dev/lightbox-toolbar.screens.test.tsx
//   nsh test --target web src/ui/controls/dev/lightbox-toolbar.screens.test.tsx
import { type App, expect, open, test } from "nsh/test";

async function start(): Promise<App> {
  const options = { colorScheme: "dark" as const };
  let app = await open("./LightboxToolbarEntry.tsx", options);
  await app.waitUntil(() => Boolean(app.storage()["harness.platform"]), { timeout: 30_000 });
  if (app.storage()["harness.platform"] === "web") {
    app.dispose();
    app = await open("./LightboxToolbarEntry.tsx", { ...options, width: 1280, height: 900 });
    await app.waitUntil(() => Boolean(app.storage()["harness.platform"]), { timeout: 30_000 });
  }
  await app.press("id:open-lightbox-toolbar");
  await app.waitFor("id:attachment-lightbox-image");
  await app.waitUntil(() => app.viewStyle("id:attachment-lightbox-image")?.effectiveOpacity === 1);
  if (app.storage()["harness.platform"] === "web") await app.hover("id:attachment-lightbox");
  await app.wait(300);
  return app;
}

test("the image viewer toolbar controls sit at the overlay size", async () => {
  using app = await start();
  const platform = app.storage()["harness.platform"] ?? "headless";
  await app.screenshot(`artifacts/mobile/${platform}/lightbox-toolbar.png`);
  const touch = platform === "android" || platform === "ios";
  const frame = touch ? 44 : 40;
  const glyph = touch ? 20 : 22;
  const gap = touch ? 4 : 12;
  const inset = touch ? 8 : 16;
  const save = touch ? "Share image" : "Save image";
  const buttons = ["label:Zoom in", "label:Zoom out", "label:Reset view", "label:Previous image", `label:${save}`, "label:Close image"];
  const layout = buttons.map((selector) => app.layout(selector)!);
  for (const [index, button] of layout.entries()) {
    expect([Math.round(button.width), Math.round(button.height)]).toEqual([frame, frame]);
    if (index > 0) expect(Math.round(button.x - (layout[index - 1]!.x + layout[index - 1]!.width))).toBe(gap);
  }
  const toolbar = app.layout("id:attachment-lightbox-toolbar")!;
  const viewport = app.layout("id:attachment-lightbox-overlay")!;
  expect(Math.round(viewport.width - (toolbar.x + toolbar.width))).toBe(inset);
  // The full-screen phone viewer adds the status bar's safe-area inset above the toolbar.
  expect(Math.round(toolbar.y)).toBeGreaterThanOrEqual(inset);
  // The glyph inside Zoom in is the overlay glyph step: 22 pt pointer, 20 pt touch.
  const icon = app.layout("id:attachment-lightbox-zoom-in-icon")!;
  expect([Math.round(icon.width), Math.round(icon.height)]).toEqual([glyph, glyph]);
});
