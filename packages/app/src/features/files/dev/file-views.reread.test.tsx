// The file view's line target is revealed once per request: a re-read recomputes the target (a new
// object, the same revision) and must not undo the reader's scroll by revealing it again.
//   nsh test src/features/files/dev/file-views.reread.test.tsx
import { type App, expect, open, test } from "nsh/test";

const ENTRY = "./Entry.tsx";
const SESSION_ROUTE = JSON.stringify({ kind: "session", hostId: "local", sessionId: "ses_fx_idle" });
const WINDOW = { platform: "macos" as const, width: 1200, height: 800, storage: { "@hoorse:app/last-route": SESSION_ROUTE } };
const ROOT = "/Users/demo/code/aurora";

async function openFiles(): Promise<App> {
  const app = await open(ENTRY, WINDOW);
  await app.waitFor("id:placeholder-session");
  await app.keyboard.press("mod+l");
  await app.waitFor("id:file-explorer-pane");
  await app.waitFor("id:file-explorer-row-0");
  return app;
}

const PAGED = Array.from({ length: 2500 }, (_, i) => "export const row" + (i + 1) + " = " + (i + 1) + ";").join("\n");

const rowInView = (app: App, n: number) => {
  const row = app.layout("text:export const row" + n + " = " + n + ";");
  const box = app.layout("id:file-code-editor");
  return Boolean(row && box && row.y >= box.y && row.y < box.y + box.height);
};

test("re-read: the reader's scroll away from the line target survives a change on disk", async () => {
  const app = await openFiles();
  await app.host.send("files.openLine", { path: "docs/paged.ts", lineStart: 1500 });
  await app.waitFor("id:file-code-editor");
  await app.waitUntil(() => rowInView(app, 1500));
  // The reader scrolls well away from the target.
  await app.scroll("id:file-code-editor", 3000);
  await app.waitUntil(() => !rowInView(app, 1500));
  // The file changes on disk (appended line): a re-read.
  await app.host.send("files.touch", { path: ROOT + "/docs/paged.ts", content: PAGED + "\nexport const extra = 1;" });
  await app.waitFor("text:2,501 lines");
  let yanked = false;
  try {
    // A buggy reveal lands with the re-read itself (the toolbar already shows the new line
    // count), so a short timeout is enough to prove it never comes.
    await app.waitUntil(() => rowInView(app, 1500), { timeout: 1500 });
    yanked = true;
  } catch {
    yanked = false;
  }
  expect(yanked).toBe(false);
  app.dispose();
});

test("new target on same page reveals again after the reader scrolled away", async () => {
  const app = await openFiles();
  await app.host.send("files.openLine", { path: "docs/paged.ts", lineStart: 1500 });
  await app.waitFor("id:file-code-editor");
  await app.waitUntil(() => rowInView(app, 1500));
  // The reader scrolls well away from the target.
  await app.scroll("id:file-code-editor", 3000);
  await app.waitUntil(() => !rowInView(app, 1500));
  // A new target on the same page (a new revision) reveals again.
  await app.host.send("files.openLine", { path: "docs/paged.ts", lineStart: 1800 });
  await app.waitUntil(() => rowInView(app, 1800));
  expect(rowInView(app, 1800)).toBe(true);
  app.dispose();
});
