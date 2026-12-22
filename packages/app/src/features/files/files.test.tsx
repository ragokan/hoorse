// The Files feature headless: the explorer (tree, expand, hidden files, refresh, filter, context menu),
// the read-only file viewer (source in one read-only Editor, following
// changes on disk; the Markdown preview with Preview | Source, a line target, a file over 1 MiB) and
// the panel's tab row ("+" menu, file tab icon and menu). Runs against the fixture app with extra files
// (dev/fixture-files.ts).
//   nsh test src/features/files/files.test.tsx
import { type App, expect, open, test } from "nsh/test";
import { alertShown, alertTexts, cancelAlerts, confirmAlerts } from "../../testing/alerts";
import { pressFile, rowNames, rowOf } from "./dev/rows";

const ENTRY = "./dev/Entry.tsx";
const SESSION_ROUTE = JSON.stringify({ kind: "session", hostId: "local", sessionId: "ses_fx_idle" });
const WINDOW = { platform: "macos" as const, width: 1200, height: 800, storage: { "@hoorse:app/last-route": SESSION_ROUTE } };
const ROOT = "/Users/demo/code/aurora";

async function openFiles(extraStorage: Record<string, string> = {}, window: { width?: number } = {}): Promise<App> {
  const app = await open(ENTRY, { ...WINDOW, ...window, storage: { ...WINDOW.storage, ...extraStorage } });
  await app.waitFor("id:placeholder-session");
  await app.keyboard.press("mod+l");
  await app.waitFor("id:file-explorer-pane");
  await app.waitFor("id:file-explorer-row-0");
  return app;
}

/** Opens a file of the folder by its path in the tree: ["docs", "plan.md"] expands docs first. */
async function openFile(app: App, folder: string, name: string): Promise<void> {
  await app.press(`label:${folder}`);
  await app.waitFor(`label:${name}`);
  await pressFile(app, name);
}

test("tree: root listing, folders first, hidden files shown by default, expand and collapse", async () => {
  const app = await openFiles();
  // Show hidden files is on by default (explorerShowHiddenFiles: true), so the dotfile is listed.
  expect(rowNames(app)).toEqual(["assets", "docs", "src", ".env.example", "package.json", "README.md"]);
  expect(app.spanStyle("id:file-explorer-row-0 >> text:assets").fontWeight).toBe(400);
  expect(app.spanStyle("id:side-panel-tab-row >> text:Files").fontWeight).toBe(400);
  await app.press("label:src");
  await app.waitFor("label:retry");
  expect(rowNames(app)).toEqual(["assets", "docs", "src", "events", "retry", "long.ts", "scheduler.ts", ".env.example", "package.json", "README.md"]);
  // Expanded paths persist per folder.
  await app.waitUntil(() => (app.storage()["@hoorse:files/explorer"] ?? "").includes('"src"'));
  await app.press("label:src");
  await app.waitUntil(() => !app.shows("label:retry"));
  expect(rowNames(app)).toEqual(["assets", "docs", "src", ".env.example", "package.json", "README.md"]);
  app.dispose();
});

test("tree: hidden files stay on for a saved preference that never set them, and off only for a saved false", async () => {
  // A preference saved before the toggle was ever used has no showHiddenFiles: the default (on) holds.
  const unset = JSON.stringify({ sortOption: "name", expandedPathsByFolder: {} });
  const app = await openFiles({ "@hoorse:files/explorer": unset });
  expect(rowNames(app)).toEqual(["assets", "docs", "src", ".env.example", "package.json", "README.md"]);
  expect(app.accessibility("id:files-hidden-toggle")?.label).toBe("Hide hidden files");
  app.dispose();

  // Only a stored false (the user turned it off) hides dotfiles.
  const off = JSON.stringify({ sortOption: "name", showHiddenFiles: false, expandedPathsByFolder: {} });
  const hidden = await openFiles({ "@hoorse:files/explorer": off });
  expect(rowNames(hidden)).toEqual(["assets", "docs", "src", "package.json", "README.md"]);
  expect(hidden.accessibility("id:files-hidden-toggle")?.label).toBe("Show hidden files");
  hidden.dispose();
});

test("tree: expanded folders restore on reopen, and a sort an earlier version saved lists by name", async () => {
  // Size and Modified sorts are gone: the saved "size" falls back to folders first, then by name.
  const saved = JSON.stringify({ sortOption: "size", showHiddenFiles: false, expandedPathsByFolder: { [`local:${ROOT}`]: [".", "src", "src/retry"] } });
  const app = await openFiles({ "@hoorse:files/explorer": saved });
  await app.waitFor("label:backoff.ts");
  expect(rowNames(app)).toEqual(["assets", "docs", "src", "events", "retry", "backoff.test.ts", "backoff.ts", "index.mjs", "long.ts", "scheduler.ts", "package.json", "README.md"]);
  app.dispose();
});

test("tree: a folder that cannot be read closes with a toast; only the root's failure takes the pane", async () => {
  const app = await openFiles();
  await app.host.send("files.fail-list", { path: "src" });
  await app.press("label:src");
  await app.waitFor("text:Could not open the folder src");
  expect(app.shows("id:files-error")).toBe(false);
  expect(rowNames(app)).toEqual(["assets", "docs", "src", ".env.example", "package.json", "README.md"]);
  await app.waitUntil(() => !(app.storage()["@hoorse:files/explorer"] ?? "").includes('"src"'));

  await app.host.send("files.fail-list", { path: "." });
  await app.press("id:files-refresh");
  await app.waitFor("id:files-error");
  app.dispose();
});

test("toolbar: hidden files toggle and refresh", async () => {
  const app = await openFiles();
  // Hidden files are on by default: the toggle offers to hide them.
  expect(app.shows("label:.env.example")).toBe(true);
  expect(app.accessibility("id:files-hidden-toggle")?.label).toBe("Hide hidden files");
  await app.press("id:files-hidden-toggle");
  await app.waitUntil(() => !app.shows("label:.env.example"));
  expect(app.accessibility("id:files-hidden-toggle")?.label).toBe("Show hidden files");
  await app.press("id:files-hidden-toggle");
  await app.waitFor("label:.env.example");

  await app.press("id:files-refresh");
  await app.waitFor("id:file-explorer-row-0");
  expect(rowNames(app)).toEqual(["assets", "docs", "src", ".env.example", "package.json", "README.md"]);
  app.dispose();
});

const ROUTE_KEY = "@hoorse:app/last-route";
/** Opens another session's route (the dev entry has no sidebar), and waits for it. */
async function goto(app: App, sessionId: string) {
  await app.host.send("files.goto", { sessionId });
  await app.waitUntil(() => (app.storage()[ROUTE_KEY] ?? "").includes(sessionId));
}

test("panel: Files follows the visible session, and a file opens in that session's panel", async () => {
  // Retained tab bodies stay mounted across switches (dc4f5cd5f2), and Files has one tab id in every scope:
  // coming back to a session whose panel was already shown must not keep the other session's Files body.
  const app = await openFiles();
  await goto(app, "ses_fx_working");
  await app.keyboard.press("mod+l");
  await app.waitFor("id:file-explorer-pane");
  // Back to the first session, whose panel is open: its Files tree is the one that shows.
  await goto(app, "ses_fx_idle");
  await app.waitFor("id:file-explorer-pane");
  await pressFile(app, "package.json");
  await app.waitFor("role:tab[package.json]");
  await app.waitFor("id:file-code-viewer");
  // The other session's panel has no such tab.
  await goto(app, "ses_fx_working");
  await app.waitFor("id:file-explorer-pane");
  expect(app.shows("role:tab[package.json]")).toBe(false);
  // Per-session panels: the first session's tab is still there when its route is back.
  await goto(app, "ses_fx_idle");
  await app.waitFor("role:tab[package.json]");
  app.dispose();
});

test("Cmd+W: on the Files tab it hides the panel, on a file tab it closes the tab and hands over to Git", async () => {
  const app = await openFiles();
  // A file tab: Cmd+W closes it and the panel stays, selecting its previous neighbour Git.
  await pressFile(app, "package.json");
  await app.waitFor("role:tab[package.json]");
  await app.keyboard.press("mod+w");
  await app.waitUntil(() => !app.shows("role:tab[package.json]"));
  await app.waitUntil(() => app.accessibility("id:side-panel-tab-git")?.selected === true);
  await app.press("role:tab[Files]");
  await app.waitFor("id:file-explorer-pane");
  // The fixed Files tab cannot close: Cmd+W hides the panel instead, and Cmd+L brings it back.
  await app.keyboard.press("mod+w");
  await app.waitUntil(() => !app.shows("id:file-explorer-pane"));
  await app.keyboard.press("mod+l");
  await app.waitFor("id:file-explorer-pane");
  app.dispose();
});

test("Cmd+W: in the side panel sheet it closes the file tab, then puts the sheet down from the fixed Git tab", async () => {
  const app = await openFiles({}, { width: 700 });
  await app.waitFor("id:side-panel-sheet-header");
  await pressFile(app, "package.json");
  await app.waitFor("role:tab[package.json]");
  await app.keyboard.press("mod+w");
  await app.waitUntil(() => !app.shows("role:tab[package.json]"));
  await app.waitUntil(() => app.accessibility("id:side-panel-tab-git")?.selected === true);
  expect(app.shows("id:side-panel-sheet-header")).toBe(true);
  await app.keyboard.press("mod+w");
  await app.waitFor("id:side-panel-sheet-header", { state: "gone" });
  app.dispose();
});

test("open: a file opens in the preview tab as highlighted source with its toolbar", async () => {
  const app = await openFiles();
  await pressFile(app, "package.json");
  await app.waitFor("id:file-code-viewer");
  expect(app.shows("id:file-panel-bar")).toBe(true);
  // The count includes a trailing newline's empty last line.
  expect(app.texts()).toContain("6 lines");
  expect(app.texts()).toContain("65 B");
  // The file's text, with no Preview | Source control.
  expect(app.texts().some((text) => text.includes('"name": "aurora"'))).toBe(true);
  expect(app.shows("id:file-preview-mode")).toBe(false);
  // The tab row shows the file's tab, selected.
  expect(app.shows("role:tab[package.json]")).toBe(true);
  // A second look-up replaces the preview tab instead of adding one.
  await app.press("role:tab[Files]");
  await app.waitFor("id:file-explorer-pane");
  await pressFile(app, "README.md");
  await app.waitFor("role:tab[README.md]");
  expect(app.shows("role:tab[package.json]")).toBe(false);
  app.dispose();
});

test("open: a name ending in a space opens that file, not its trimmed sibling", async () => {
  const app = await openFiles();
  await app.host.send("files.touch", { path: `${ROOT}/notes.txt`, content: "the plain one\n" });
  await app.host.send("files.touch", { path: `${ROOT}/notes.txt `, content: "the spaced one\n" });
  await app.press("id:files-refresh");
  // A row's accessibility name drops the trailing space; the longer name sorts second.
  const rows = () => rowNames(app).flatMap((name, index) => (name.trim() === "notes.txt" ? [index] : []));
  await app.waitUntil(() => rows().length === 2);
  await app.press(`id:file-explorer-row-${rows()[1]}`);
  await app.waitFor("id:file-code-viewer");
  expect(app.texts().some((text) => text.includes("the spaced one"))).toBe(true);
  app.dispose();
});

test("source: follows changes on disk, and says when the file is deleted", async () => {
  const app = await openFiles();
  await pressFile(app, "package.json");
  await app.waitFor("id:file-code-viewer");
  await app.host.send("files.touch", { path: `${ROOT}/package.json`, content: "{\n  \"name\": \"theirs\"\n}\n" });
  await app.waitFor("text:4 lines");
  expect(app.texts().some((text) => text.includes('"name": "theirs"'))).toBe(true);
  await app.host.send("files.touch", { path: `${ROOT}/package.json`, content: null });
  await app.waitFor("text:The file was deleted.");
  expect(app.shows("id:file-code-viewer")).toBe(false);
  app.dispose();
});

test("markdown: Preview shows the front matter table, Source the highlighted text", async () => {
  const app = await openFiles();
  await openFile(app, "docs", "plan.md");
  await app.waitFor("id:markdown-front-matter");
  expect(app.texts()).toContain("Retry plan");
  expect(app.texts()).toContain("webhooks, retries");
  expect(app.shows("id:file-preview-mode")).toBe(true);
  await app.press("id:file-mode-source");
  await app.waitFor("id:file-code-viewer");
  expect(app.shows("id:markdown-front-matter")).toBe(false);
  await app.press("id:file-mode-preview");
  await app.waitFor("id:markdown-front-matter");
  expect(app.shows("id:file-code-viewer")).toBe(false);
  app.dispose();
});

test("markdown: each view keeps its scroll position while the other shows", async () => {
  const app = await openFiles();
  await openFile(app, "docs", "long.md");
  await app.waitFor("id:markdown-preview-body");
  const top = (id: string) => app.layout(id)?.y ?? Number.NaN;
  const previewTop = top("id:markdown-preview-body");
  await app.scroll("id:markdown-preview-body", 500);
  await app.waitUntil(() => top("id:markdown-preview-body") < previewTop - 100);
  const previewScrolled = top("id:markdown-preview-body");

  await app.press("id:file-mode-source");
  await app.waitFor("id:file-code-viewer");
  // The source Editor owns its scroll: page down inside it twice and its first section
  // scrolls above its box (the headless screen still lists the rows it makes, so judge by place).
  const section1InView = () => {
    const row = app.layout("text:## Section 1");
    const box = app.layout("id:file-code-editor");
    return Boolean(row && box && row.y >= box.y && row.y < box.y + box.height);
  };
  expect(section1InView()).toBe(true);
  await app.press("id:file-code-editor >> text:## Section 1");
  await app.keyboard.press("pagedown");
  await app.keyboard.press("pagedown");
  await app.waitUntil(() => !section1InView());

  await app.press("id:file-mode-preview");
  await app.waitUntil(() => app.layout("id:markdown-preview-body")?.hidden === false);
  expect(top("id:markdown-preview-body")).toBe(previewScrolled);
  await app.press("id:file-mode-source");
  await app.waitUntil(() => app.layout("id:file-code-block")?.hidden === false);
  expect(section1InView()).toBe(false);
  app.dispose();
});

test("html: opens as source, with no Preview", async () => {
  const app = await openFiles();
  await openFile(app, "docs", "report.html");
  await app.waitFor("id:file-code-viewer");
  expect(app.shows("id:file-preview-mode")).toBe(false);
  expect(app.texts().some((text) => text.includes("<h1>Report</h1>"))).toBe(true);
  app.dispose();
});

test("a file of 2,500 lines reads in one Editor on desktop: the toolbar counts every line", async () => {
  const app = await openFiles();
  await openFile(app, "docs", "paged.ts");
  await app.waitFor("id:file-code-editor");
  expect(app.texts()).toContain("2,500 lines");
  expect(app.texts().some((text) => text.includes("row1 = 1"))).toBe(true);
  app.dispose();
});

test("line target: a link to a line opens Source at that line in the file's one Editor", async () => {
  const app = await openFiles();
  await app.host.send("files.openLine", { path: "docs/paged.ts", lineStart: 1500 });
  await app.waitFor("id:file-code-editor");
  // The line target is revealed in the Editor: its row is in the box, the page's first row above it.
  const rowInView = (text: string) => {
    const row = app.layout(`text:${text}`);
    const box = app.layout("id:file-code-editor");
    return Boolean(row && box && row.y >= box.y && row.y < box.y + box.height);
  };
  await app.waitUntil(() => rowInView("export const row1500 = 1500;"));
  expect(rowInView("export const row1001 = 1001;")).toBe(false);
  // Another line of the same file scrolls back to it.
  await app.host.send("files.openLine", { path: "docs/paged.ts", lineStart: 20 });
  await app.waitUntil(() => rowInView("export const row20 = 20;"));

  // A Markdown file at a line opens Source, not Preview.
  await app.host.send("files.openLine", { path: "docs/plan.md", lineStart: 3 });
  await app.waitFor("role:tab[plan.md]");
  await app.waitFor("id:file-code-viewer");
  expect(app.shows("id:markdown-front-matter")).toBe(false);
  // Preview is one press away, and the front matter is a table there.
  await app.press("id:file-mode-preview");
  await app.waitFor("id:markdown-front-matter");
  app.dispose();
});

test("markdown over 1 MiB opens on Source, in one Editor on desktop, and Preview stays one press away", async () => {
  const app = await openFiles();
  await openFile(app, "docs", "big.md");
  await app.waitFor("id:file-code-viewer");
  expect(app.shows("id:file-preview-mode")).toBe(true);
  expect(app.shows("id:markdown-preview-body")).toBe(false);
  expect(app.texts()).toContain("36,003 lines");
  expect(app.texts()).toContain("1.0 MB");
  app.dispose();
});

test("markdown over 200 KB leaves plain paths as text; written links and web addresses still work", async () => {
  const app = await openFiles();
  const links = "Plain docs/plan.md and src/retry/backoff.ts:2 here.\n\nWritten [the backoff](../src/retry/backoff.ts) and https://example.com/spec.\n";
  // A link is an element of its own, between word joiners; a plain path is only part of its paragraph's text.
  const link = (text: string) => `text:/^\\x{FFFC}?\\x{2060}?${text}\\x{2060}?\\x{FFFC}?$/`;
  const preview = async (name: string, content: string) => {
    await app.host.send("files.touch", { path: `${ROOT}/docs/${name}`, content });
    await app.host.send("files.openLine", { path: `docs/${name}` });
    await app.waitFor(link("the backoff"));
  };
  await preview("small-report.md", links);
  expect(app.shows(link("docs/plan.md"))).toBe(true);
  expect(app.shows(link("src/retry/backoff.ts:2"))).toBe(true);
  await app.press("role:tab[Files]");

  await preview("large-report.md", links + "\nA paragraph of notes.\n".repeat(9_000));
  expect(app.shows(link("docs/plan.md"))).toBe(false);
  expect(app.shows(link("src/retry/backoff.ts:2"))).toBe(false);
  expect(app.shows(link("https://example.com/spec"))).toBe(true);
  await app.press(link("the backoff"));
  await app.waitFor("role:tab[backoff.ts]");
  app.dispose();
});

test("markdown: front matter over 64 KiB stays text", async () => {
  const app = await openFiles();
  await openFile(app, "docs", "wide.md");
  await app.waitFor("id:markdown-preview-body");
  expect(app.shows("id:markdown-front-matter")).toBe(false);
  app.dispose();
});

test("filter: matches files, opens one, and a folder reveals in the tree", async () => {
  const app = await openFiles();
  await app.type("id:files-filter", "backoff");
  await app.waitFor("id:files-filter-result-src/retry/backoff.ts");
  expect(app.shows("id:files-filter-result-src/retry/backoff.test.ts")).toBe(true);
  await app.press("id:files-filter-result-src/retry/backoff.ts");
  await app.waitFor("role:tab[backoff.ts]");

  await app.press("role:tab[Files]");
  await app.waitFor("id:files-filter");
  await app.clear("id:files-filter");
  await app.type("id:files-filter", "retry");
  await app.waitFor("id:files-filter-result-src/retry");
  await app.press("id:files-filter-result-src/retry");
  await app.waitFor("label:backoff.test.ts");
  expect(app.value("id:files-filter")).toBe("");

  await app.type("id:files-filter", "zzz-nothing");
  await app.waitFor("text:No matching files or folders");
  expect(app.texts()).toContain("Search skips files that Git ignores.");
  await app.press("id:files-filter-clear");
  await app.waitFor("id:file-explorer-row-0");
  app.dispose();
});

test("filter: hidden files show in the results while Show hidden files is on (the default)", async () => {
  const app = await openFiles();
  await app.type("id:files-filter", ".env");
  await app.waitFor("id:files-filter-result-.env.example");
  await app.press("id:files-hidden-toggle");
  await app.waitFor("text:No matching files or folders");
  expect(app.shows("id:files-filter-result-.env.example")).toBe(false);
  await app.press("id:files-hidden-toggle");
  await app.waitFor("id:files-filter-result-.env.example");
  app.dispose();
});

test("context menu: the file actions with Delete last, and no create, rename or duplicate", async () => {
  const app = await openFiles();
  await app.rightClick(rowOf(app, "package.json"));
  await app.waitFor("role:menu");
  for (const label of ["Open file", "Open in default app", "Copy path", "Copy relative path", "Reveal in Finder", "Delete"]) {
    expect(app.shows(`role:menuitem[${label}]`)).toBe(true);
  }
  // Reveal in Files is for the tree's own rows only where the entry is not already in it.
  expect(app.shows("role:menuitem[Reveal in Files]")).toBe(false);
  // Delete is the last item, after the separator.
  const labels = app.texts().filter((text) => text === "Delete" || text === "Copy relative path" || text === "Add to chat");
  expect(labels.at(-1)).toBe("Delete");
  for (const label of ["New file", "New folder", "Rename", "Duplicate", "Discard changes", "Open in Zed"]) {
    expect(app.shows(`role:menuitem[${label}]`)).toBe(false);
  }
  await app.press("role:menuitem[Copy path]");
  await app.waitUntil(() => app.clipboard() === `${ROOT}/package.json`);
  await app.waitUntil(() => !app.shows("role:menu"));

  await app.rightClick(rowOf(app, "package.json"));
  await app.waitFor("role:menu");
  await app.press("role:menuitem[Copy relative path]");
  await app.waitUntil(() => app.clipboard() === "package.json");
  await app.waitUntil(() => !app.shows("role:menu"));

  // A folder: Collapse folder once expanded, no Open file.
  await app.press("label:src");
  await app.waitFor("label:retry");
  await app.rightClick(rowOf(app, "src"));
  await app.waitFor("role:menu");
  expect(app.shows("role:menuitem[Open file]")).toBe(false);
  // Delete is offered on a folder row too.
  expect(app.shows("role:menuitem[Delete]")).toBe(true);
  // A folder on this Mac opens in Zed, and no menu offers any other editor.
  expect(app.shows("role:menuitem[Open in Zed]")).toBe(true);
  expect(app.texts().filter((text) => text.startsWith("Open in "))).toEqual(["Open in Zed"]);
  await app.press("role:menuitem[Collapse folder]");
  await app.waitUntil(() => !app.shows("label:retry"));
  app.dispose();
});

test("file tab menu: the shared file actions, and Reveal in Files shows the file in the tree", async () => {
  const app = await openFiles();
  await app.press("label:src");
  await app.waitFor("label:long.ts");
  await pressFile(app, "long.ts");
  await app.waitFor("role:tab[long.ts]");
  await app.rightClick("role:tab[long.ts]");
  await app.waitFor("role:menu");
  for (const label of ["Open in default app", "Reveal in Files", "Copy path", "Copy relative path", "Reveal in Finder", "Delete"]) {
    expect(app.shows(`role:menuitem[${label}]`)).toBe(true);
  }
  for (const label of ["Rename", "Duplicate", "Discard changes", "Add to chat"]) {
    expect(app.shows(`role:menuitem[${label}]`)).toBe(false);
  }
  await app.press("role:menuitem[Reveal in Files]");
  await app.waitFor("id:file-explorer-pane");
  await app.waitUntil(() => app.shows("label:long.ts"));
  app.dispose();
});

test("panel: Files and Git are the fixed tabs, and the + menu offers New Side chat only", async () => {
  const app = await openFiles();
  expect(app.shows("role:tab[Files]")).toBe(true);
  expect(app.shows("role:tab[Git]")).toBe(true);
  expect(app.shows("role:tab[Changes]")).toBe(false);
  expect(app.shows("label:Close Git")).toBe(false);
  await app.press("id:side-panel-new-tab");
  await app.waitFor("role:menu");
  expect(app.shows("role:menuitem[New terminal]")).toBe(false);
  expect(app.shows("text:No main chat to fork")).toBe(true);
  expect(app.enabled("id:side-panel-new-side-chat")).toBe(false);
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("role:menu"));
  app.dispose();
});

test("delete: a file's menu asks first; Cancel keeps it, Delete removes it and confirms with a toast", async () => {
  const app = await openFiles();
  await app.rightClick(rowOf(app, "package.json"));
  await app.waitFor("role:menu");
  cancelAlerts(app);
  await app.press("role:menuitem[Delete]");
  await alertShown(app);
  expect(alertTexts(app)).toContain("Delete package.json?");
  expect(alertTexts(app)).toContain("This can't be undone.");
  expect(rowNames(app)).toContain("package.json");

  await app.rightClick(rowOf(app, "package.json"));
  await app.waitFor("role:menu");
  confirmAlerts(app);
  await app.press("role:menuitem[Delete]");
  await alertShown(app);
  await app.waitFor("text:Deleted package.json");
  await app.waitUntil(() => !rowNames(app).includes("package.json"));
  app.dispose();
});

test("delete: an open file tab shows the existing deleted state once its file is removed", async () => {
  const app = await openFiles();
  await pressFile(app, "package.json");
  await app.waitFor("id:file-code-viewer");
  await app.press("role:tab[Files]");
  await app.waitFor("id:file-explorer-pane");
  await app.rightClick("id:file-explorer-row-4");
  await app.waitFor("role:menu");
  confirmAlerts(app);
  await app.press("role:menuitem[Delete]");
  await alertShown(app);
  await app.waitUntil(() => !rowNames(app).includes("package.json"));
  await app.waitFor("text:Deleted package.json");
  await app.press("role:tab[package.json]");
  await app.waitFor("text:The file was deleted.");
  expect(app.shows("id:file-code-viewer")).toBe(false);
  app.dispose();
});

test("delete: a folder asks with its name and everything in it, drops its subtree and marks an open tab deleted", async () => {
  const app = await openFiles();
  await openFile(app, "docs", "plan.md");
  await app.waitFor("id:markdown-front-matter");
  await app.press("role:tab[Files]");
  await app.waitFor("id:file-explorer-pane");
  expect(rowNames(app)).toContain("docs");
  expect(rowNames(app)).toContain("plan.md");

  await app.rightClick(rowOf(app, "docs"));
  await app.waitFor("role:menu");
  cancelAlerts(app);
  await app.press("role:menuitem[Delete]");
  await alertShown(app);
  expect(alertTexts(app)).toContain("Delete the folder docs and everything in it?");
  expect(alertTexts(app)).toContain("This can't be undone.");
  expect(rowNames(app)).toContain("docs");
  expect(rowNames(app)).toContain("plan.md");

  await app.rightClick(rowOf(app, "docs"));
  await app.waitFor("role:menu");
  confirmAlerts(app);
  await app.press("role:menuitem[Delete]");
  await alertShown(app);
  await app.waitUntil(() => !rowNames(app).includes("docs"));
  await app.waitFor("text:Deleted docs");
  expect(rowNames(app)).not.toContain("plan.md");
  await app.press("role:tab[plan.md]");
  await app.waitFor("text:The file was deleted.");
  app.dispose();
});

test("delete to Trash: file and folder ask with the Trash wording, button and toast", async () => {
  const app = await openFiles();
  await app.host.send("files.delete-moves-to-trash", { enabled: true });
  await app.rightClick(rowOf(app, "package.json"));
  await app.waitFor("role:menu");
  // The menu item stays Delete even when it moves to the Trash.
  cancelAlerts(app);
  await app.press("role:menuitem[Delete]");
  await alertShown(app);
  expect(alertTexts(app)).toContain("Move package.json to the Trash?");
  expect(alertTexts(app)).toContain("You can restore it from the Trash.");
  expect(alertTexts(app)).not.toContain("This can't be undone.");
  expect(alertTexts(app)).toContain("Move to Trash");
  expect(rowNames(app)).toContain("package.json");

  await app.rightClick(rowOf(app, "package.json"));
  await app.waitFor("role:menu");
  confirmAlerts(app);
  await app.press("role:menuitem[Delete]");
  await alertShown(app);
  await app.waitFor("text:Moved package.json to the Trash");
  await app.waitUntil(() => !rowNames(app).includes("package.json"));

  await app.rightClick(rowOf(app, "docs"));
  await app.waitFor("role:menu");
  confirmAlerts(app);
  await app.press("role:menuitem[Delete]");
  await alertShown(app);
  expect(alertTexts(app)).toContain("Move the folder docs and everything in it to the Trash?");
  expect(alertTexts(app)).toContain("You can restore it from the Trash.");
  await app.waitUntil(() => !rowNames(app).includes("docs"));
  await app.waitFor("text:Moved docs to the Trash");

  // A failed Trash command shows the daemon's error and deletes nothing.
  await app.host.send("files.fail-delete", { error: "trash: Permission denied" });
  await app.rightClick(rowOf(app, "README.md"));
  await app.waitFor("role:menu");
  confirmAlerts(app);
  await app.press("role:menuitem[Delete]");
  await alertShown(app);
  await app.waitFor("text:trash: Permission denied");
  expect(rowNames(app)).toContain("README.md");
  app.dispose();
});
