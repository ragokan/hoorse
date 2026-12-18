// The Changes list's file rows (file-list.tsx): the status letter and its colour, the name, the counts or Binary,
// the row's accessible name and selection, and the tree view's indent.
//   nsh test src/features/git/dev/file-list.test.tsx
import { type App, expect, open, test } from "nsh/test";
import { FOLDERS } from "../../../core/fixtures";

const ENTRY = "./Entry.tsx";
const MAC = { platform: "macos" as const, width: 1440, height: 900 };
const SESSION_ROUTE = JSON.stringify({ kind: "session", hostId: "local", sessionId: "ses_fx_idle" });
/** A saved side panel left closed, so the column (wide, two-pane) presentation is the one used. */
const CLOSED_PANEL = JSON.stringify({ version: 1, width: 780, panels: { [`local\u0000${FOLDERS.aurora}\u0000ses_fx_idle`]: { tabs: [], activeTabId: "files", previewTabId: null, open: false } } });

async function openChanges(): Promise<App> {
  const app = await open(ENTRY, { clock: {}, ...MAC, storage: { "@hoorse:app/last-route": SESSION_ROUTE, "@hoorse:app/side-panel": CLOSED_PANEL } });
  await app.waitFor("id:composer-diff-stat-pill", { timeout: 15000 });
  await app.press("id:composer-diff-stat-pill");
  await app.waitFor("id:git-file-list");
  return app;
}

const ROW = "id:git-file-unstaged-src/dispatch/backoff.ts";
const NEW = "id:git-file-untracked-test/jitter.test.ts";

test("a file row: letter, name and counts, its accessible name, and the selected row's look", async () => {
  using app = await openChanges();
  await app.waitFor(NEW);
  for (const text of ["M", "src/dispatch/backoff.ts", "+2", "−1"]) expect(app.shows(`${ROW} >> text:${text}`)).toBe(true);
  for (const text of ["U", "test/jitter.test.ts", "+5", "−0"]) expect(app.shows(`${NEW} >> text:${text}`)).toBe(true);
  expect(app.accessibility(ROW)?.label).toBe("src/dispatch/backoff.ts, Modified");
  expect(app.accessibility(NEW)?.label).toBe("test/jitter.test.ts, Untracked");
  expect(app.accessibility(`${NEW} >> text:U`)?.label).toBe("Untracked");
  // An untracked file's letter takes the addition colour; a modified one's doesn't.
  expect(app.spanStyle(`${NEW} >> text:U`).color).not.toBe(app.spanStyle(`${ROW} >> text:M`).color);
  // The selected row (the first file) is filled and names its file in the brighter colour.
  const name = (row: string, file: string) => app.spanStyle(`${row} >> text:${file}`).color;
  expect([app.accessibility(ROW)?.selected, app.accessibility(NEW)?.selected]).toEqual([true, false]);
  expect(app.viewStyle(ROW)?.backgroundColor).toBeDefined();
  expect(app.viewStyle(NEW)?.backgroundColor).toBeUndefined();
  expect(name(ROW, "src/dispatch/backoff.ts")).not.toBe(name(NEW, "test/jitter.test.ts"));
  await app.press(NEW);
  await app.waitUntil(() => app.accessibility(NEW)?.selected === true);
  expect(app.accessibility(ROW)?.selected).toBe(false);
  expect(app.viewStyle(NEW)?.backgroundColor).toBeDefined();
});

test("a binary file says Binary instead of counts, and the tree view indents a file by its depth", async () => {
  using app = await openChanges();
  await app.host.send("git.edit", { directory: FOLDERS.aurora, files: [{ file: "assets/logo.png", status: "modified", patch: "", binary: true }] });
  const LOGO = "id:git-file-unstaged-assets/logo.png";
  await app.waitFor(LOGO);
  expect(app.shows(`${LOGO} >> text:Binary`)).toBe(true);
  expect(app.shows(`${LOGO} >> text:+0`)).toBe(false);
  const flat = app.layout(`${LOGO} >> text:M`)!.x;
  await app.press("id:git-list-tree-toggle");
  await app.press("id:git-dir-unstaged-assets");
  await app.waitFor(`${LOGO} >> text:logo.png`);
  expect(app.layout(`${LOGO} >> text:M`)!.x - flat).toBe(28);
});
