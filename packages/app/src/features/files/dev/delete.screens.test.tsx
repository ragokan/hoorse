// Frames for the Files Delete action on the web target (desktop 1200 x 800 and phone width 390 x 844):
// the file menu, the folder menu, the Trash confirm dialog for a file and for a folder, the phone
// sheet, and one permanent-delete dialog for a daemon without a Trash command.
//   nsh test --target web src/features/files/dev/delete.screens.test.tsx
// Saved to artifacts/files-delete/.
import { type App, open, test } from "nsh/test";
import { rowOf } from "./rows";

const ENTRY = "./Entry.tsx";
const ROUTE_KEY = "@hoorse:app/last-route";
const SESSION_ROUTE = JSON.stringify({ kind: "session", hostId: "local", sessionId: "ses_fx_idle" });
const WINDOW = { platform: "macos" as const, width: 1200, height: 800, storage: { [ROUTE_KEY]: SESSION_ROUTE } };

async function openFiles(options: typeof WINDOW | (Omit<typeof WINDOW, "width" | "height"> & { width: number; height: number }) = WINDOW): Promise<App> {
  const app = await open(ENTRY, options);
  await app.waitFor("id:placeholder-session");
  await app.keyboard.press("mod+l");
  await app.waitFor("id:file-explorer-pane");
  await app.waitFor("id:file-explorer-row-0");
  return app;
}

async function shot(app: App, name: string) {
  await app.wait(400);
  await app.screenshot("artifacts/files-delete/" + name + ".png");
}

async function closeMenu(app: App) {
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("role:menu"));
}

test("desktop: file menu and folder menu", async () => {
  const app = await openFiles();
  await app.host.send("files.delete-moves-to-trash", { enabled: true });
  await app.rightClick(rowOf(app, "package.json"));
  await app.waitFor("role:menu");
  await shot(app, "file-menu");
  await closeMenu(app);
  await app.rightClick(rowOf(app, "docs"));
  await app.waitFor("role:menu");
  await shot(app, "folder-menu");
  await closeMenu(app);
  app.dispose();
});

test("desktop: the confirm dialog for a file and for a folder, and the permanent wording", async () => {
  const app = await openFiles();
  // A daemon without a Trash command keeps the permanent wording.
  await app.rightClick(rowOf(app, "package.json"));
  await app.waitFor("role:menu");
  await app.press("role:menuitem[Delete]");
  await app.waitFor("id:confirm-dialog");
  await shot(app, "confirm-permanent");
  await app.press("id:confirm-dialog-cancel");
  await app.waitUntil(() => !app.shows("id:confirm-dialog"));

  await app.host.send("files.delete-moves-to-trash", { enabled: true });
  await app.rightClick(rowOf(app, "package.json"));
  await app.waitFor("role:menu");
  await app.press("role:menuitem[Delete]");
  await app.waitFor("id:confirm-dialog");
  await shot(app, "confirm-file");
  await app.press("id:confirm-dialog-cancel");
  await app.waitUntil(() => !app.shows("id:confirm-dialog"));

  await app.rightClick(rowOf(app, "docs"));
  await app.waitFor("role:menu");
  await app.press("role:menuitem[Delete]");
  await app.waitFor("id:confirm-dialog");
  await shot(app, "confirm-folder");
  await app.press("id:confirm-dialog-cancel");
  await app.waitUntil(() => !app.shows("id:confirm-dialog"));
  app.dispose();
});

test("phone 390x844: row menu and the confirm sheet", async () => {
  const app = await openFiles({ ...WINDOW, width: 390, height: 844 });
  await app.host.send("files.delete-moves-to-trash", { enabled: true });
  await app.rightClick("id:file-explorer-row-4");
  await app.waitFor("role:menu");
  await shot(app, "phone-file-menu");
  await app.press("role:menuitem[Delete]");
  await app.waitFor("id:confirm-dialog");
  await shot(app, "phone-confirm");
  await app.press("id:confirm-dialog-cancel");
  await app.waitUntil(() => !app.shows("id:confirm-dialog"));
  app.dispose();
});
