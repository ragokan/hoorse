// The Open in Zed header button, the header editor slot's default (testing/editor-buttons-app.tsx, launches
// stubbed and recorded): one button per header, labelled "Open in Zed", the folder or the active file (the
// session header always, the folder header only while the side panel has the focus), a remote host over SSH,
// none for a host with no SSH address, the bundle tool after a missing command, and "Zed isn't installed".
// In a headless Chrome (no window) it saves a screenshot:
//   nsh test --target web src/app/editor-buttons.test.tsx   → artifacts/app/editor-buttons.png
import { createShot, box } from "../testing/screenshot";
import { type App, expect, open, test } from "nsh/test";

const ENTRY = "./testing/editor-buttons-app.tsx";
const FOLDER = "/Users/demo/code/aurora";
const SESSION = JSON.stringify({ kind: "session", hostId: "local", sessionId: "ses_fx_idle" });

const launched = (app: App) => app.texts().find((t) => t.startsWith("launched:"))?.slice("launched:".length) ?? "";
const label = (app: App, header: string) => app.accessibility(`id:${header} >> id:folder-open-in-zed`)?.name ?? null;
const shot = createShot(200, (name: string) => `artifacts/app/${name}.png`);

async function openApp(): Promise<App> {
  const app = await open(ENTRY, { platform: "macos", width: 1300, height: 820, storage: { "@hoorse:app/last-route": SESSION } });
  await app.waitFor("id:editor-probes");
  await app.waitUntil(() => label(app, "session-header") !== null && label(app, "remote-header") !== null);
  return app;
}

test("a local host's header gets one Open in Zed button, 28 pt, that opens the folder", async () => {
  const app = await openApp();
  // One editor button per header, Zed's: each header's editor group holds that button and nothing else.
  expect(app.count("id:session-header >> id:folder-open-in-zed")).toBe(1);
  expect(app.count("id:session-header >> id:folder-editor-buttons >> role:button")).toBe(1);
  expect(app.count("id:folder-header >> id:folder-editor-buttons >> role:button")).toBe(1);
  const zed = box(app, "id:session-header >> id:folder-open-in-zed")!;
  expect({ width: zed.width, height: zed.height }).toEqual({ width: 28, height: 28 });
  expect(label(app, "session-header")).toBe("Open in Zed");
  // The glyph (the `code` icon) isn't readable here: the frames show it.
  await shot(app, "editor-buttons");
  await app.press("id:session-header >> id:folder-open-in-zed");
  await app.waitUntil(() => launched(app) === `zed ${FOLDER}`);
  await app.press("id:folder-header >> id:folder-open-in-zed");
  await app.waitUntil(() => launched(app) === `zed ${FOLDER}|zed ${FOLDER}`);
  app.dispose();
});

// The 300 ms rest isn't observable headless: the runner's hover has settled past it.
test("the tooltip names the target", async () => {
  const app = await openApp();
  await app.hover("id:session-header >> id:folder-open-in-zed");
  await app.waitFor("text:Open in Zed");
  app.dispose();
});

test("the active file: the session header always, the folder header only while the side panel has the focus", async () => {
  const app = await openApp();
  await app.press("id:open-file");
  await app.press("id:session-header >> id:folder-open-in-zed");
  await app.waitUntil(() => launched(app) === `zed ${FOLDER} ${FOLDER}/src/events.ts:12`);
  await app.press("id:focus-panel");
  await app.press("id:folder-header >> id:folder-open-in-zed");
  await app.waitUntil(() => launched(app).endsWith(`|zed ${FOLDER} ${FOLDER}/src/events.ts:12`));
  await app.press("id:focus-chat");
  await app.press("id:folder-header >> id:folder-open-in-zed");
  await app.waitUntil(() => launched(app).endsWith(`|zed ${FOLDER}`));
  app.dispose();
});

test("a remote host opens over SSH; a host with no SSH address gets no buttons", async () => {
  const app = await openApp();
  expect(app.shows("id:unknown-header >> id:folder-editor-buttons")).toBe(false);
  await app.press("id:remote-header >> id:folder-open-in-zed");
  await app.waitUntil(() => launched(app) === "zed ssh://buildbox.local/srv/app");
  app.dispose();
});

test("a missing command falls through to the bundle tool, then LaunchServices; with none, Zed isn't installed", async () => {
  const app = await openApp();
  await app.press("id:zed-cli-missing");
  await app.press("id:session-header >> id:folder-open-in-zed");
  await app.waitUntil(() => launched(app) === `/Applications/Zed.app/Contents/MacOS/cli ${FOLDER}`);
  // No command and no bundle tool: macOS opens the app by its bundle id, wherever it is installed.
  await app.press("id:zed-commands-missing");
  await app.press("id:session-header >> id:folder-open-in-zed");
  await app.waitUntil(() => launched(app).endsWith(`|open -b dev.zed.Zed ${FOLDER}`));
  const before = launched(app);
  await app.press("id:zed-missing");
  await app.press("id:session-header >> id:folder-open-in-zed");
  await app.waitFor("text:Zed isn't installed");
  expect(launched(app)).toBe(before);
  app.dispose();
});
