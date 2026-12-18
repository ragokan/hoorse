// Merged test files: each former file keeps its tests under its own describe.
// Run: nsh test src/features/files/files.entry.test.tsx
import { describe, type App, expect, open, test } from "nsh/test";
import { pressFile, rowOf } from "./dev/rows";

describe("files-chat.test", () => {
  const ENTRY = "./dev/Entry.tsx";
  const ROOT = "/Users/demo/code/aurora";
  const RECORD_KEY = "@hoorse:files-dev/add-to-chat";
  const SESSION_ROUTE = JSON.stringify({ kind: "session", hostId: "local", sessionId: "ses_fx_idle" });
  const FOLDER_ROUTE = JSON.stringify({ kind: "folder", hostId: "local", folder: ROOT });

  async function openFiles(route = SESSION_ROUTE): Promise<App> {
    const app = await open(ENTRY, { clock: {}, platform: "macos", width: 1200, height: 800, storage: { "@hoorse:app/last-route": route } });
    await app.wait(200);
    await app.keyboard.press("mod+l");
    await app.waitFor("id:file-explorer-pane");
    await app.waitFor("id:file-explorer-row-0");
    return app;
  }

  const recorded = (app: App): unknown[] => JSON.parse(app.storage()[RECORD_KEY] ?? "[]");

  test("add to chat: a file row's menu sends the whole file to the session's composer", async () => {
    const app = await openFiles();
    await app.rightClick(rowOf(app, "package.json"));
    await app.waitFor("role:menu");
    expect(app.shows("role:menuitem[Add to chat]")).toBe(true);
    await app.press("role:menuitem[Add to chat]");
    await app.waitUntil(() => recorded(app).length === 1);
    expect(recorded(app)[0]).toEqual({
      session: { hostId: "local", sessionId: "ses_fx_idle" },
      folder: ROOT,
      path: "package.json",
      selection: { kind: "whole_file" },
    });
    await app.waitUntil(() => !app.shows("role:menu"));
    expect(app.shows("id:file-explorer-pane")).toBe(true);

    // A folder has no Add to chat.
    await app.rightClick(rowOf(app, "docs"));
    await app.waitFor("role:menu");
    expect(app.shows("role:menuitem[Copy path]")).toBe(true);
    expect(app.shows("role:menuitem[Add to chat]")).toBe(false);
    await app.keyboard.press("escape");
    await app.waitUntil(() => !app.shows("role:menu"));
    app.dispose();
  });

  test("add to chat: in the side panel sheet the sheet goes down, so the chat that took the file shows", async () => {
    // A window too narrow for a column: the panel is a bottom sheet over the chat (be448fd84b).
    const app = await open(ENTRY, { clock: {}, platform: "macos", width: 700, height: 800, storage: { "@hoorse:app/last-route": SESSION_ROUTE } });
    await app.wait(200);
    await app.keyboard.press("mod+l");
    await app.waitFor("id:side-panel-sheet-header");
    await app.waitFor("id:file-explorer-row-0");
    await app.rightClick(rowOf(app, "package.json"));
    await app.waitFor("role:menu");
    await app.press("role:menuitem[Add to chat]");
    await app.waitUntil(() => recorded(app).length === 1);
    await app.waitFor("id:side-panel-sheet-header", { state: "gone" });
    app.dispose();
  });

  test("add to chat: a filter result's menu, and none on a file tab", async () => {
    const app = await openFiles();
    await app.type("id:files-filter", "backoff");
    await app.waitFor("id:files-filter-result-src/retry/backoff.ts");
    await app.rightClick("id:files-filter-result-src/retry/backoff.ts");
    await app.waitFor("role:menu");
    await app.press("role:menuitem[Add to chat]");
    await app.waitUntil(() => recorded(app).length === 1);
    expect((recorded(app)[0] as { path: string }).path).toBe("src/retry/backoff.ts");
    await app.waitUntil(() => !app.shows("role:menu"));

    await app.press("id:files-filter-result-src/retry/backoff.ts");
    await app.waitFor("role:tab[backoff.ts]");
    await app.rightClick("role:tab[backoff.ts]");
    await app.waitFor("role:menu");
    expect(app.shows("role:menuitem[Copy path]")).toBe(true);
    expect(app.shows("role:menuitem[Add to chat]")).toBe(false);
    app.dispose();
  });

  test("add to chat: no item where no session shows the folder", async () => {
    const app = await openFiles(FOLDER_ROUTE);
    await app.rightClick(rowOf(app, "package.json"));
    await app.waitFor("role:menu");
    expect(app.shows("role:menuitem[Copy path]")).toBe(true);
    expect(app.shows("role:menuitem[Add to chat]")).toBe(false);
    app.dispose();
  });
});

describe("files-download.test", () => {
  const ENTRY = "./dev/Entry.tsx";
  const SESSION_ROUTE = JSON.stringify({ kind: "session", hostId: "local", sessionId: "ses_fx_idle" });
  const RECORD_KEY = "@hoorse:files-dev/downloads";

  const downloads = (app: App): { path: string; size: number }[] => JSON.parse(app.storage()[RECORD_KEY] ?? "[]");

  async function openFiles(): Promise<App> {
    const app = await open(ENTRY, { clock: {}, platform: "macos", width: 1200, height: 800, storage: { "@hoorse:app/last-route": SESSION_ROUTE } });
    await app.wait(200);
    await app.keyboard.press("mod+l");
    await app.waitFor("id:file-explorer-pane");
    await app.waitFor("id:file-explorer-row-0");
    return app;
  }

  test("a file row's Download saves the file into Downloads with a toast; a taken name gets (1)", async () => {
    const app = await openFiles();
    await app.rightClick(rowOf(app, "package.json"));
    await app.waitFor("role:menu");
    await app.press("role:menuitem[Download]");
    await app.waitUntil(() => downloads(app).length === 1);
    expect(downloads(app)[0]?.path).toBe("/Users/demo/Downloads/package.json");
    expect(downloads(app)[0]!.size).toBeGreaterThan(0);
    await app.waitFor("id:download-toast");
    expect(app.texts()).toContain("Downloaded to /Users/demo/Downloads/package.json");
    // A folder has no Download.
    await app.rightClick(rowOf(app, "docs"));
    await app.waitFor("role:menu");
    expect(app.shows("role:menuitem[Download]")).toBe(false);
    await app.keyboard.press("escape");
    await app.waitUntil(() => !app.shows("role:menu"));
    await app.rightClick(rowOf(app, "package.json"));
    await app.waitFor("role:menu");
    await app.press("role:menuitem[Download]");
    await app.waitUntil(() => downloads(app).length === 2);
    expect(downloads(app)[1]?.path).toBe("/Users/demo/Downloads/package (1).json");
    app.dispose();
  });

  test("a file with no preview offers Download, which saves its bytes", async () => {
    const app = await openFiles();
    app.host.send("files.openLine", { path: "assets/archive.bin" });
    await app.waitFor("id:file-binary");
    expect(app.texts()).toContain("Binary preview unavailable");
    await app.press("id:file-download");
    await app.waitUntil(() => downloads(app).length === 1);
    expect(downloads(app)[0]).toEqual({ path: "/Users/demo/Downloads/archive.bin", size: 8 });
    app.dispose();
  });
});

describe("files-links.test", () => {
  const ENTRY = "./dev/Entry.tsx";
  const SESSION_ROUTE = JSON.stringify({ kind: "session", hostId: "local", sessionId: "ses_fx_idle" });
  const WINDOW = { clock: {}, platform: "macos" as const, width: 1200, height: 800, storage: { "@hoorse:app/last-route": SESSION_ROUTE } };

  async function openFiles(): Promise<App> {
    const app = await open(ENTRY, WINDOW);
    await app.waitFor("id:placeholder-session");
    await app.keyboard.press("mod+l");
    await app.waitFor("id:file-explorer-pane");
    await app.waitFor("id:file-explorer-row-0");
    return app;
  }

  test("files.reveal: expands the ancestors, selects the entry and scrolls it into view, from another tab", async () => {
    const app = await openFiles();
    // A file tab in front: the Files tab isn't showing when the request comes.
    await pressFile(app, "package.json");
    await app.waitFor("role:tab[package.json]");
    await app.waitFor("id:file-code-viewer");
    expect(app.shows("label:backoff.ts")).toBe(false);
    await app.host.send("files.reveal", { path: "src/retry/backoff.ts" });
    await app.waitFor("id:file-explorer-pane");
    await app.waitFor("label:backoff.ts");
    expect(app.storage()["@hoorse:files-dev/reveal-taken"]).toBe("true");
    // Its folders opened (src, src/retry), and the row is selected.
    expect(app.shows("label:retry")).toBe(true);
    expect(app.shows("label:scheduler.ts")).toBe(true);
    await app.waitUntil(() => app.accessibility("label:backoff.ts")?.selected === true);
    expect(app.accessibility("label:scheduler.ts")?.selected).not.toBe(true);
    app.dispose();
  });

  test("files.reveal: a folder opens when asked to expand; a path outside the folder opens nothing", async () => {
    const app = await openFiles();
    await app.host.send("files.reveal", { path: "docs", expand: true });
    await app.waitUntil(() => app.accessibility("label:docs")?.selected === true);
    await app.waitUntil(() => app.accessibility("label:docs")?.expanded === true);
    // Outside the folder: refused, and the selection stays.
    await app.host.send("files.reveal", { path: "/Users/demo/code/other/x.ts" });
    expect(app.storage()["@hoorse:files-dev/reveal-taken"]).toBe("false");
    await app.wait(100);
    expect(app.accessibility("label:docs")?.selected).toBe(true);
    app.dispose();
  });

  test("image: a PNG opens in the zoomable image panel", async () => {
    const app = await openFiles();
    await app.press("label:assets");
    await app.waitFor("label:logo.png");
    await pressFile(app, "logo.png");
    await app.waitFor("id:image-file-preview");
    expect(app.shows("id:file-code-viewer")).toBe(false);
    app.dispose();
  });

  test("markdown: a web link opens outside, a relative link opens the file", async () => {
    const app = await openFiles();
    await app.press("label:docs");
    await app.waitFor("label:plan.md");
    await pressFile(app, "plan.md");
    await app.waitFor("id:markdown-preview-body");
    expect(app.shows("id:markdown-front-matter")).toBe(true);
    await app.press("text:the spec");
    await app.waitUntil(() => app.openedUrls().includes("https://example.com/spec"));
    await app.press("text:the backoff");
    await app.waitFor("role:tab[backoff.ts]");
    await app.waitFor("id:file-code-viewer");
    app.dispose();
  });

  test("markdown: a link to a line opens the file on Source at that line", async () => {
    const app = await openFiles();
    await app.press("label:docs");
    await app.waitFor("label:with-image.md");
    await pressFile(app, "with-image.md");
    await app.waitFor("id:markdown-preview-body");
    await app.press("text:a line of the backoff");
    await app.waitFor("role:tab[backoff.ts]");
    await app.waitFor("id:file-code-viewer");
    // A code file has no Preview | Source control.
    expect(app.shows("id:file-preview-mode")).toBe(false);
    app.dispose();
  });

  test("markdown: the preview holds remote images and declines unsupported image sources", async () => {
    const app = await openFiles();
    await app.press("label:docs");
    await pressFile(app, "image-sources.md");
    await app.waitFor("id:markdown-preview-body");
    await app.waitFor("id:markdown-preview-image-held");
    await app.waitFor("text:Network path (unavailable)");
    await app.waitFor("text:FTP image (unavailable)");
    expect(app.count("id:markdown-preview-image")).toBe(0);
    expect(app.requests().some(({ url }) => url.startsWith("https://example.com/"))).toBe(false);
    app.dispose();
  });

  const reads = (app: App): string[] => JSON.parse(app.storage()["@hoorse:files-dev/reads"] ?? "[]");

  test("markdown: a relative image is read from the host next to the document and drawn in place; a missing one says so", async () => {
    const app = await openFiles();
    await app.press("label:docs");
    await app.waitFor("label:plan.md");
    // A document with no image reads no image.
    await pressFile(app, "plan.md");
    await app.waitFor("id:markdown-preview-body");
    await app.wait(300);
    expect(reads(app).some((path) => path.endsWith("logo.png"))).toBe(false);

    await app.press("role:tab[Files]");
    await app.waitFor("label:with-image.md");
    await pressFile(app, "with-image.md");
    await app.waitFor("id:markdown-preview-body");
    // ../assets/logo.png of docs/with-image.md.
    await app.waitUntil(() => reads(app).some((path) => path.endsWith("assets/logo.png")));
    // The preview draws it from the read (Markdown's `renderImage`), not from a `data:` URL written into the text,
     // labelled with the document's alt text.
    await app.waitFor("id:markdown-preview-image");
    expect(app.accessibility("id:markdown-preview-image")?.name).toBe("Aurora logo");
    // ../assets/diagram.png doesn't exist: the fallback text appears in its place (source.ts `imageFallbackText`).
    await app.waitFor("text:Old diagram (unavailable)");
    expect(app.count("id:markdown-preview-image")).toBe(1);
    app.dispose();
  });
});

describe("files-reconnect.test", () => {
  const ENTRY = "./dev/Entry.tsx";
  const SESSION_ROUTE = JSON.stringify({ kind: "session", hostId: "local", sessionId: "ses_fx_idle" });
  const WINDOW = { platform: "macos" as const, width: 1200, height: 800, storage: { "@hoorse:app/last-route": SESSION_ROUTE } };
  const ROOT = "/Users/demo/code/aurora";

  const link = (app: App, status: "online" | "offline" | "connecting") => app.host.send("files.link", { status });

  async function openApp(): Promise<App> {
    const app = await open(ENTRY, WINDOW);
    await app.waitFor("id:placeholder-session");
    return app;
  }

  async function openFiles(app: App): Promise<void> {
    await app.keyboard.press("mod+l");
    await app.waitFor("id:file-explorer-pane");
  }

  test("Files opened while the host is away waits, and lists by itself once it is back", async () => {
    const app = await openApp();
    await link(app, "offline");
    await openFiles(app);
    await app.waitFor("id:files-host-offline");
    expect(app.texts()).toContain("Host is not connected");
    expect(app.shows("id:files-error")).toBe(false);
    expect(app.shows("id:file-explorer-row-0")).toBe(false);
    await link(app, "online");
    await app.waitFor("id:file-explorer-row-0");
    expect(app.shows("id:files-host-offline")).toBe(false);
    expect(app.shows("label:package.json")).toBe(true);
    app.dispose();
  });

  test("Files opened while the host is connecting shows loading, then the tree", async () => {
    const app = await openApp();
    await link(app, "connecting");
    await openFiles(app);
    await app.waitFor("id:files-loading");
    expect(app.shows("id:files-host-offline")).toBe(false);
    await link(app, "online");
    await app.waitFor("id:file-explorer-row-0");
    app.dispose();
  });

  test("a tree Files has listed stays through a reconnect, and is read again once the host is back", async () => {
    const app = await openApp();
    await openFiles(app);
    await app.waitFor("id:file-explorer-row-0");
    await app.press("label:src");
    await app.waitFor("label:retry");
    await link(app, "offline");
    await app.wait(300);
    expect(app.shows("id:files-host-offline")).toBe(false);
    expect(app.shows("label:retry")).toBe(true);
    expect(app.shows("label:package.json")).toBe(true);

    // Something written while the app was away from the host shows once it is back.
    await app.host.send("files.touch", { path: `${ROOT}/zz-new.txt`, content: "new\n" });
    await link(app, "online");
    await app.waitFor("label:zz-new.txt");
    expect(app.shows("label:retry")).toBe(true);
    app.dispose();
  });

  test("an open file stays on screen with a Reconnecting mark, and the mark goes with the connection", async () => {
    const app = await openApp();
    await openFiles(app);
    await app.waitFor("id:file-explorer-row-0");
    await pressFile(app, "package.json");
    await app.waitFor("id:file-code-viewer");
    expect(app.shows("id:file-pane-reconnecting")).toBe(false);

    await link(app, "offline");
    await app.waitFor("id:file-pane-reconnecting");
    expect(app.texts()).toContain("Reconnecting…");
    expect(app.shows("id:file-code-viewer")).toBe(true);
    expect(app.shows("id:file-pane-offline")).toBe(false);
    expect(app.texts().some((text) => text.includes('"name": "aurora"'))).toBe(true);

    await link(app, "online");
    await app.waitUntil(() => !app.shows("id:file-pane-reconnecting"));
    expect(app.shows("id:file-code-viewer")).toBe(true);
    app.dispose();
  });

  test("a file tab that has not loaded waits for the host and loads by itself", async () => {
    const app = await openApp();
    await link(app, "offline");
    await app.host.send("files.openLine", { path: "src/retry/backoff.ts", lineStart: 2 });
    await app.waitFor("role:tab[backoff.ts]");
    await app.waitFor("id:file-pane-offline");
    expect(app.texts()).toContain("Host is not connected");
    expect(app.shows("id:file-pane-reconnecting")).toBe(false);
    await link(app, "online");
    await app.waitFor("id:file-code-viewer");
    expect(app.shows("id:file-pane-offline")).toBe(false);
    expect(app.texts().some((text) => text.includes("export function backoff"))).toBe(true);
    app.dispose();
  });

  test("filter: results stay while the host is away, a new search says so and runs once it is back", async () => {
    const app = await openApp();
    await openFiles(app);
    await app.waitFor("id:file-explorer-row-0");
    await app.type("id:files-filter", "backoff");
    await app.waitFor("id:files-filter-result-src/retry/backoff.ts");
    await link(app, "offline");
    await app.wait(300);
    expect(app.shows("id:files-filter-result-src/retry/backoff.ts")).toBe(true);
    expect(app.shows("id:files-filter-offline")).toBe(false);

    await app.clear("id:files-filter");
    await app.type("id:files-filter", "scheduler");
    await app.waitFor("id:files-filter-offline");
    expect(app.texts()).toContain("Host is not connected");
    // No Retry while the host is away, and no failure.
    expect(app.shows("id:files-filter-error")).toBe(false);
    expect(app.shows("label:Retry")).toBe(false);

    await link(app, "online");
    await app.waitFor("id:files-filter-result-src/scheduler.ts");
    expect(app.shows("id:files-filter-offline")).toBe(false);
    app.dispose();
  });
});

describe("files.screenshots.test (salvaged assertions)", () => {
  const ENTRY = "./dev/Entry.tsx";
  const SESSION_ROUTE = JSON.stringify({ kind: "session", hostId: "local", sessionId: "ses_fx_idle" });
  const WINDOW = { platform: "macos" as const, width: 1200, height: 800, storage: { "@hoorse:app/last-route": SESSION_ROUTE } };

  test("the files pane header is 44 tall", async () => {
    const app = await open(ENTRY, WINDOW);
    await app.waitFor("id:placeholder-session");
    await app.keyboard.press("mod+l");
    await app.waitFor("id:file-explorer-row-0");
    expect(app.layout("id:files-pane-header")?.height).toBe(44);
    app.dispose();
  });
});
