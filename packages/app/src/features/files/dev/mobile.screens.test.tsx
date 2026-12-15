// Files and the side panel on a real device, drawn (docs/mobile.md). One device at a time:
//   scripts/device-test.sh ios src/features/files/dev/mobile.screens.test.tsx
//   scripts/device-test.sh android src/features/files/dev/mobile.screens.test.tsx
// Screenshots go to artifacts/mobile/<platform>/files-*.png.
import { type App, expect, open, test } from "nsh/test";

const ENTRY = "./Entry.tsx";
const ROUTE_KEY = "@hoorse:app/last-route";
const SESSION_ROUTE = JSON.stringify({ kind: "session", hostId: "local", sessionId: "ses_fx_idle" });

async function openOnDevice(): Promise<{ app: App; name: string }> {
  const storage = { [ROUTE_KEY]: SESSION_ROUTE };
  let opened: { app: App; name: string };
  try {
    opened = { app: await open(ENTRY, { platform: "android", storage }), name: "android" };
  } catch {
    opened = { app: await open(ENTRY, { platform: "ios", storage }), name: "ios" };
  }
  await opened.app.waitFor("id:placeholder-session", { timeout: 20_000 });
  await opened.app.waitFor("id:launch-cover", { state: "gone", timeout: 15_000 });
  return opened;
}

test("the file tab, its close cross and the file actions; the tree; the Markdown preview, drawn", async () => {
  const { app, name } = await openOnDevice();
  // The placeholder session has no panel toggle: opening a file opens the panel on it.
  await app.host.send("files.openLine", { path: "package.json" });
  await app.waitFor("role:tab[package.json]", { timeout: 15_000 });
  await app.waitFor("id:file-code-viewer");
  await app.wait(500);
  await app.screenshot("artifacts/mobile/" + name + "/files-file.png");
  // Native frames round to physical pixels (28 pt is 73.5 px at 420 dpi).
  const tabHeight = app.layout("role:tab[package.json]")!.height;
  expect(Math.abs(tabHeight - 28)).toBeLessThan(0.5);

  // The compact sheet's header has the file's actions; a column's tab has its long-press menu.
  if (app.shows("id:file-sheet-actions")) {
    await app.press("id:file-sheet-actions");
    await app.waitFor("id:file-sheet-copy-path");
    await app.wait(400);
    await app.screenshot("artifacts/mobile/" + name + "/files-file-actions.png");
    await app.press("id:file-sheet-copy-path");
    await app.waitFor("id:file-sheet-copy-path", { state: "gone" });
  } else {
    await app.longPress("role:tab[package.json]");
    await app.waitFor("id:file-tab-copy-path");
    await app.wait(400);
    await app.screenshot("artifacts/mobile/" + name + "/files-file-actions.png");
    await app.press("id:file-tab-copy-path");
    await app.waitFor("id:file-tab-copy-path", { state: "gone" });
  }
  expect(app.shows("id:file-reveal")).toBe(false);

  // A .mjs file: the native table names its fence "javascript", so the engine colors it (plain through the web name "mjs").
  await app.host.send("files.openLine", { path: "src/retry/index.mjs" });
  await app.waitFor("role:tab[index.mjs]", { timeout: 15_000 });
  await app.waitFor("id:file-code-viewer");
  await app.wait(500);
  await app.screenshot("artifacts/mobile/" + name + "/files-native-colors.png");

  await app.press("role:tab[Files]");
  await app.waitFor("id:file-explorer-row-0");
  await app.wait(300);
  await app.screenshot("artifacts/mobile/" + name + "/files-tree.png");

  // A long press opens the row's actions: no Finder, no default app, no editors on a phone.
  await app.longPress("id:file-explorer-row-3");
  await app.waitFor("id:file-explorer-row-3-copy-path");
  await app.wait(400);
  await app.screenshot("artifacts/mobile/" + name + "/files-row-actions.png");
  expect(app.shows("id:file-explorer-row-3-reveal")).toBe(false);
  expect(app.shows("id:file-explorer-row-3-open-in-default-app")).toBe(false);
  await app.press("id:file-explorer-row-3-copy-path");
  await app.waitFor("id:file-explorer-row-3-copy-path", { state: "gone" });

  await app.press("label:docs");
  await app.waitFor("label:plan.md");
  await app.press("label:plan.md");
  await app.waitFor("id:markdown-front-matter");
  await app.wait(500);
  await app.screenshot("artifacts/mobile/" + name + "/files-markdown.png");
  app.dispose();
});
