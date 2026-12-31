// The shell without windows: in a browser (`platform.os === "web"`, as `nsh test --target web` runs
// it) the main window's content renders in the page at the viewport's size with the macOS window's
// layout, the page's lifecycle stands in for the window's state, and nothing desktop-only is offered.
// Headless; the drawing itself is checked by the --target web screenshot runs (see the README).
import { boxId as box } from "../testing/screenshot";
import { expect, open, test } from "nsh/test";

const probe = (app: { texts(): string[] }) => app.texts().find((t) => t.startsWith("visible:")) ?? "";

test("in a browser the main window's content fills the page with the window's layout", async () => {
  using app = await open("./testing/web-app.tsx", { platform: "web", width: 1200, height: 800 });
  await app.waitFor("id:placeholder-new");
  // The panes stand 4 pt off the window's edge and each other: the sidebar's 300, then the main one.
  expect(box(app, "sidebar-frame")).toEqual({ x: 4, y: 4, width: 300, height: 792 });
  expect(box(app, "screen-header")).toEqual({ x: 308, y: 4, width: 888, height: 44 });
  // The window's chrome stays, so screenshots match the AppKit window's: the sidebar toggle at the right end of the
  // sidebar's chrome row under the lights (304 − 12 − 28).
  expect(box(app, "menu-button")?.x).toBe(264);
});

test("in a browser the page's lifecycle makes the app visible; no folder picker", async () => {
  const app = await open("./testing/web-app.tsx", { platform: "web", width: 1200, height: 800 });
  await app.waitFor("id:web-probe");
  // windowState() is null in a browser: without the page standing in, the app would count as hidden
  // and stop its polling and host retries.
  await app.waitUntil(() => probe(app).startsWith("visible:true"));
  expect(probe(app)).toContain("picker:false");
  try {
    await app.setLifecycle("background");
  } catch (error) {
    // setLifecycle runs headless only; in a real browser the checks above are the test.
    if (!/unsupported/.test(String(error))) throw error;
    app.dispose();
    return;
  }
  await app.waitUntil(() => probe(app).startsWith("visible:false focused:false"));
  await app.setLifecycle("active");
  await app.waitUntil(() => probe(app).startsWith("visible:true focused:true"));
  app.dispose();
});