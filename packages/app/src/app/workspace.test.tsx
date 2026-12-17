// The session header's shell parts (testing/workspace-app.tsx): the side panel toggle's owner, the
// header's editor slot, HostUnreachable and path links from the timeline.
import { type App, expect, open, test } from "nsh/test";

const ENTRY = "./testing/workspace-app.tsx";
const WINDOW = { platform: "macos" as const, width: 1200, height: 800 };
const SESSION = JSON.stringify({ kind: "session", hostId: "local", sessionId: "ses_fx_idle" });
const state = (app: { texts(): string[] }) => app.texts().find((t) => t.startsWith("route:")) ?? "";

async function openApp() {
  const app = await open(ENTRY, { clock: {}, ...WINDOW, storage: { "@hoorse:app/last-route": SESSION } });
  await app.waitFor("id:workspace-state");
  await app.waitUntil(() => state(app).startsWith("route:session") && state(app).includes("open:"));
  return app;
}

test("with traffic lights the header's toggle shows while the panel is hidden, the column's while it shows", async () => {
  const app = await openApp();
  await app.waitUntil(() => state(app).includes("open:false"));
  expect(app.count("id:side-panel-toggle")).toBe(1);
  expect(app.layout("id:side-panel-toggle")!.x < 600).toBe(true);
  await app.press("id:side-panel-toggle");
  await app.waitUntil(() => state(app).includes("open:true"));
  // Now the column's own, at the right of its tab rail.
  await app.waitUntil(() => app.count("id:side-panel-toggle") === 1 && app.layout("id:side-panel-toggle")!.x > 900);
  await app.press("id:side-panel-toggle");
  await app.waitUntil(() => state(app).includes("open:false"));
  // Focus mode hides an open panel: the header's toggle shows it again and leaves focus mode.
  await app.press("id:side-panel-toggle");
  await app.waitUntil(() => state(app).includes("open:true"));
  await app.keyboard.press("mod+shift+f");
  await app.waitUntil(() => app.count("id:side-panel-toggle") === 1 && app.layout("id:side-panel-toggle")!.x < 600);
  await app.press("id:side-panel-toggle");
  await app.waitUntil(() => app.layout("id:side-panel-toggle")!.x > 900);
  app.dispose();
});

test("sheet and column hand off: a column the user opened stays hidden when the window narrows", async () => {
  const app = await openApp();
  await app.waitUntil(() => state(app).includes("open:false"));
  await app.press("id:side-panel-toggle");
  await app.waitUntil(() => state(app).includes("column:true"));
  // Narrower than the sidebar, the chat and the narrowest panel: no column, and no sheet either.
  await app.setViewport(900, 800);
  await app.waitUntil(() => state(app).includes("column:false"));
  expect(state(app)).toContain("sheet:false");
  expect(state(app)).toContain("open:true");
  await app.setViewport(1200, 800);
  await app.waitUntil(() => state(app).includes("column:true"));
  app.dispose();
});

test("sheet and column hand off: a sheet becomes the column when it fits, and the sheet again when it doesn't", async () => {
  const app = await openApp();
  await app.waitUntil(() => state(app).includes("open:false"));
  await app.setViewport(900, 800);
  await app.press("id:side-panel-toggle");
  await app.waitUntil(() => state(app).includes("sheet:true"));
  expect(state(app)).toContain("open:false");
  await app.setViewport(1200, 800);
  await app.waitUntil(() => state(app).includes("column:true"));
  expect(state(app)).toContain("sheet:false");
  await app.setViewport(900, 800);
  await app.waitUntil(() => state(app).includes("sheet:true"));
  expect(state(app)).toContain("open:false");
  // Leaving the route puts the sheet down (useRouteFocusChanges); coming back doesn't raise it. The sheet covers the
  // probes, so the probe armed while the column shows leaves the route as the sheet comes up.
  await app.setViewport(1200, 800);
  await app.waitUntil(() => state(app).includes("column:true"));
  await app.press("id:leave-on-sheet");
  await app.setViewport(900, 800);
  await app.waitUntil(() => state(app).startsWith("route:history"));
  await app.press("id:go-session");
  await app.waitUntil(() => state(app).startsWith("route:session"));
  expect(state(app)).toContain("sheet:false");
  app.dispose();
});

test("the header's editor slot gets the folder and the session", async () => {
  const app = await openApp();
  const editor = app.texts().find((t) => t.startsWith("editor:")) ?? "";
  expect(editor.endsWith(":ses_fx_idle")).toBe(true);
  expect(editor.length > "editor::ses_fx_idle".length).toBe(true);
  app.dispose();
});

test("an unreachable host offers Retry and Manage host", async () => {
  const app = await openApp();
  expect(state(app)).toContain("unreachable:false");
  await app.press("id:go-offline");
  await app.waitUntil(() => state(app).includes("unreachable:true"));
  await app.waitFor("id:workspace-unreachable");
  expect(app.texts().some((t) => t.startsWith("Cannot reach "))).toBe(true);
  expect(app.texts().includes("Host status: Error")).toBe(true);
  expect(app.texts().includes("Fixture error")).toBe(true);
  await app.press("id:workspace-unreachable-manage-host");
  await app.waitUntil(() => state(app).startsWith("route:settings:host"));
  await app.press("id:workspace-unreachable-retry");
  await app.waitUntil(() => state(app).includes("unreachable:false"));
  app.dispose();
});

test("path links: a file opens at its lines, a folder reveals in Files, a folder outside opens its route", async () => {
  const app = await openApp();
  await app.press("id:link-file");
  await app.waitUntil(() => state(app).includes("opened:file:src/a.ts"));
  expect(state(app)).toContain("open:true");
  expect(state(app)).toContain("file:src/a.ts:3-9");
  await app.press("id:link-dir");
  await app.waitUntil(() => state(app).includes("opened:directory:src"));
  expect(state(app)).toContain("active:files");
  expect(state(app)).toContain("reveals:src expand:true");
  await app.press("id:link-outside");
  await app.waitUntil(() => state(app).includes("opened:outside-directory:"));
  const folder = /opened:outside-directory:(\S+)/.exec(state(app))![1]!;
  expect(folder.endsWith("/elsewhere")).toBe(true);
  await app.waitUntil(() => state(app).startsWith(`route:folder:${folder}`));
  app.dispose();
});
test("a session, new or folder route coming into focus retries its failed host; other routes don't", async () => {
  const app = await openApp();
  const fail = async () => {
    await app.press("id:go-offline");
    await app.waitUntil(() => state(app).includes("unreachable:true"));
  };
  await fail();
  // No retry without a route focus.
  await app.wait(300);
  expect(state(app)).toContain("unreachable:true");
  await app.press("id:go-folder");
  await app.waitUntil(() => state(app).startsWith("route:folder") && state(app).includes("unreachable:false"));
  await fail();
  await app.press("id:go-history");
  await app.waitUntil(() => state(app).startsWith("route:history"));
  await app.wait(300);
  expect(state(app)).toContain("unreachable:true");
  await app.press("id:go-session");
  await app.waitUntil(() => state(app).startsWith("route:session") && state(app).includes("unreachable:false"));
  app.dispose();
});

test("a screen can hide the side panel while it shows a state; the panel stays open", async () => {
  const app = await openApp();
  await app.press("id:side-panel-toggle");
  await app.waitUntil(() => state(app).includes("open:true") && state(app).includes("column:true"));
  await app.press("id:toggle-suppress");
  await app.waitUntil(() => state(app).includes("open:true") && state(app).includes("column:false"));
  // No toggle while suppressed, neither the column's nor a header's.
  expect(app.count("id:side-panel-toggle")).toBe(0);
  await app.press("id:toggle-suppress");
  await app.waitUntil(() => state(app).includes("column:true"));
  expect(app.count("id:side-panel-toggle")).toBe(1);
  app.dispose();
});

test("focus mode swaps the screen header for the exit bar", async () => {
  const app = await openApp();
  await app.waitFor("id:normal-header");
  expect(app.count("id:workspace-focus-mode-bar")).toBe(0);
  await app.keyboard.press("mod+shift+f");
  await app.waitFor("id:workspace-exit-focus-mode");
  expect(app.count("id:normal-header")).toBe(0);
  // The Mac's small icon frame stays 20 pt; its press area grows invisibly (IconButton's hitSlop).
  expect([app.layout("id:workspace-exit-focus-mode")!.width, app.layout("id:workspace-exit-focus-mode")!.height]).toEqual([20, 20]);
  await app.press("id:workspace-exit-focus-mode");
  await app.waitFor("id:normal-header");
  expect(app.count("id:workspace-focus-mode-bar")).toBe(0);
  app.dispose();
});

const PHONE = { platform: "android" as const, width: 412, height: 915, safeArea: { top: 24, bottom: 24 } };
const SESSION_ROUTE = JSON.stringify({ kind: "session", hostId: "local", sessionId: "ses_fx_idle" });

async function openSheet(app?: App): Promise<App> {
  app ??= await open(ENTRY, { clock: {}, ...PHONE, storage: { "@hoorse:app/last-route": SESSION_ROUTE } });
  await app.waitFor("id:side-panel-toggle");
  await app.waitFor("id:launch-cover", { state: "gone" });
  await app.press("id:side-panel-toggle");
  await app.waitFor("id:side-panel-sheet-header");
  return app;
}

test("phone: a drag down on the sheet's header or its handle closes it", async () => {
  const app = await openSheet();
  await app.drag("id:side-panel-sheet-header", { x: 0, y: 500 }, { hold: 0 });
  await app.waitFor("id:side-panel-sheet-header", { state: "gone" });
  await openSheet(app);
  await app.drag("label:Bottom sheet handle", { x: 0, y: 500 }, { hold: 0 });
  await app.waitFor("id:side-panel-sheet-header", { state: "gone" });
  app.dispose();
});

test("phone: a drag down on the sheet's body does not close it", async () => {
  const app = await openSheet();
  await app.drag("id:side-panel-body", { x: 0, y: 500 }, { hold: 0 });
  await app.wait(300);
  await app.waitFor("id:side-panel-sheet-header");
  app.dispose();
});
