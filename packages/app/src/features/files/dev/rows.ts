// The explorer's rows in a test. The tree is NSH's Tree: its own row carries the item's label and takes a press as a
// selection, so a file opens by a press on the row's content (`file-explorer-row-<n>`), found here by its name.
import type { App } from "nsh/test";

/** Opens the Files tab of the session an app launched on, once its first row shows. */
export async function showFiles(app: App): Promise<App> {
  await app.waitFor("id:placeholder-session");
  await app.keyboard.press("mod+l");
  await app.waitFor("id:file-explorer-pane");
  await app.waitFor("id:file-explorer-row-0");
  return app;
}

/** The names of the rows made so far, top to bottom. */
export function rowNames(app: App): string[] {
  const names: string[] = [];
  for (let i = 0; i < 400; i++) {
    if (!app.shows(`id:file-explorer-row-${i}-name`)) break;
    names.push(app.accessibility(`id:file-explorer-row-${i}-name`)?.name ?? "");
  }
  return names;
}

/** The selector of the row's content, which holds the context menu and the drag source. */
export function rowOf(app: App, name: string): string {
  const index = rowNames(app).indexOf(name);
  if (index < 0) throw new Error(`no row named ${name}`);
  return `id:file-explorer-row-${index}`;
}

/** Presses the file's row, as a click on it does: it selects the file and opens it in the preview tab. */
export async function pressFile(app: App, name: string): Promise<void> {
  await app.press(rowOf(app, name));
}
