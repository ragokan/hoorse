import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { createLogger } from "../../logger.js";
import type { SessionOutboundMessage } from "@hoorse/protocol/messages";
import {
  ServerControlSession,
  type FindInFolder,
  type SessionLifecycleIntent,
} from "./server-control-session.js";

test("accepted administrative lifecycle phases are debug, missing handlers still warn", async () => {
  const lines: Array<{ level: number; requestId: string }> = [];
  const logger = createLogger(
    { level: "debug" },
    { write: (line: string) => lines.push(JSON.parse(line)) },
  );
  const intents: SessionLifecycleIntent[] = [];
  const control = new ServerControlSession({
    host: { emit() {} },
    clientId: "admin",
    onLifecycleIntent: (intent) => intents.push(intent),
    sessionLogger: logger,
  });
  await control.handleRestartServerRequest("restart", "cli_restart");
  expect(intents.map((intent) => intent.type)).toEqual(["restart"]);
  expect(lines).toMatchObject([{ level: 20, requestId: "restart" }]);
  const refused = new ServerControlSession({
    host: { emit() {} },
    clientId: "admin",
    onLifecycleIntent: null,
    sessionLogger: logger,
  });
  await refused.handleRestartServerRequest("missing");
  expect(lines.at(-1)).toMatchObject({ level: 40, requestId: "missing" });
});

function folderSearch(findInFolder: FindInFolder) {
  const messages: SessionOutboundMessage[] = [];
  const session = new ServerControlSession({
    host: { emit: (message) => messages.push(message) },
    clientId: "files",
    onLifecycleIntent: null,
    sessionLogger: createLogger({ level: "silent" }),
    findInFolder,
  });
  return async (request: {
    query: string;
    cwd?: string;
    matchMode?: "suffix";
    limit?: number;
    includeFiles?: boolean;
    includeDirectories?: boolean;
  }) => {
    await session.handleDirectorySuggestionsRequest({
      type: "directory_suggestions_request",
      requestId: "search",
      ...request,
    });
    const reply = messages.pop();
    if (reply?.type !== "directory_suggestions_response") throw new Error("no reply");
    return reply.payload;
  };
}

test("folder search asks OpenCode once with the requested kinds and trims native directory rows", async () => {
  const asked: unknown[] = [];
  const search = folderSearch(async (input) => {
    asked.push(input);
    return [
      { path: "src/", type: "directory" },
      { path: "src/app.ts", type: "file" },
    ];
  });
  const payload = await search({
    cwd: "/repo",
    query: "app",
    includeFiles: true,
    includeDirectories: true,
    limit: 10,
  });
  expect(asked).toEqual([{ directory: "/repo", query: "app", type: undefined, limit: 10 }]);
  expect(payload).toMatchObject({
    entries: [
      { path: "src", kind: "directory" },
      { path: "src/app.ts", kind: "file" },
    ],
    directories: ["src"],
    error: null,
  });
  await search({ cwd: "/repo", query: "app", includeFiles: true, includeDirectories: false });
  expect(asked.at(-1)).toMatchObject({ type: "file", limit: 30 });
  expect((await search({ cwd: "/repo", query: "  " })).entries).toEqual([]);
  expect(asked).toHaveLength(2);
});

test("a typed folder is normalized before OpenCode searches it, and ~ names the home folder", async () => {
  const asked: string[] = [];
  const search = folderSearch(async (input) => {
    asked.push(input.directory);
    return [];
  });
  await search({ cwd: "/work/./project/../project/", query: "app", includeFiles: true });
  await search({ cwd: "~/project/", query: "app", includeFiles: true });
  expect(asked).toEqual(["/work/project", join(homedir(), "project")]);
});

// Add project sends a typed absolute path as `cwd` plus its last name, asking for folders only.
test("a folders-only search under a typed folder walks it without OpenCode and answers relative rows", async () => {
  const parent = realpathSync.native(mkdtempSync(join(tmpdir(), "add-project-search-")));
  try {
    for (const name of ["acme-web", "acme-api", "other"]) mkdirSync(join(parent, name));
    writeFileSync(join(parent, "acme-notes.md"), "");
    const search = folderSearch(async () => {
      throw new Error("OpenCode was asked");
    });
    const folders = { includeFiles: false, includeDirectories: true, limit: 30 };
    const typed = await search({ cwd: `${parent}/`, query: "acme", ...folders });
    expect(typed.error).toBeNull();
    expect(typed.directories.toSorted()).toEqual(["acme-api", "acme-web"]);
    const children = await search({ cwd: `${parent}/`, query: "", ...folders });
    expect(children.directories.toSorted()).toEqual(["acme-api", "acme-web", "other"]);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

test("file links keep only whole trailing segments of OpenCode's fuzzy rows", async () => {
  const search = folderSearch(async () => [
    { path: "src/foo/baz.test.ts", type: "file" },
    { path: "lib/xfoo/bar.ts", type: "file" },
    { path: "src/Foo/Bar.ts", type: "file" },
    { path: "deep/foo/bar.ts", type: "file" },
  ]);
  const payload = await search({
    cwd: "/nowhere",
    query: "foo/bar.ts",
    matchMode: "suffix",
    includeFiles: true,
    includeDirectories: false,
    limit: 1,
  });
  expect(payload.entries).toEqual([{ path: "src/Foo/Bar.ts", kind: "file" }]);
});

test("a file link naming an exact path opens it even where native search skips it, never outside the folder", async () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "folder-search-")));
  try {
    mkdirSync(join(root, "repo", "dist"), { recursive: true });
    writeFileSync(join(root, "repo", "dist", "out.js"), "");
    writeFileSync(join(root, "secret.txt"), "");
    symlinkSync(join(root, "secret.txt"), join(root, "repo", "escape.txt"));
    const search = folderSearch(async () => []);
    const request = {
      cwd: join(root, "repo"),
      matchMode: "suffix" as const,
      includeFiles: true,
      includeDirectories: false,
      limit: 1,
    };
    expect((await search({ ...request, query: "dist/out.js" })).entries).toEqual([
      { path: "dist/out.js", kind: "file" },
    ]);
    expect((await search({ ...request, query: "escape.txt" })).entries).toEqual([]);
    expect((await search({ ...request, query: "../secret.txt" })).entries).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a failed native search answers with its error, not an empty success", async () => {
  const search = folderSearch(async () => {
    throw new Error("OpenCode is unavailable");
  });
  expect(await search({ cwd: "/repo", query: "x", includeFiles: true })).toMatchObject({
    entries: [],
    error: "OpenCode is unavailable",
  });
});

test.each(["..", "..."])(
  "exact link paths starting with %s resolve as typed, relative or absolute",
  async (prefix) => {
    const cwd = realpathSync.native(mkdtempSync(join(tmpdir(), "folder-search-")));
    try {
      mkdirSync(join(cwd, `${prefix}docs`));
      writeFileSync(join(cwd, `${prefix}docs`, "notes.md"), "");
      writeFileSync(join(cwd, `${prefix}notes.md`), "");
      const search = folderSearch(async () => []);
      const entries = [
        { path: `${prefix}docs/notes.md`, kind: "file" as const },
        { path: `${prefix}docs`, kind: "directory" as const },
        { path: `${prefix}notes.md`, kind: "file" as const },
      ];
      for (const entry of entries)
        for (const query of [entry.path, `./${entry.path}`, join(cwd, entry.path)]) {
          const payload = await search({
            cwd,
            query,
            matchMode: "suffix",
            includeFiles: true,
            includeDirectories: true,
            limit: 1,
          });
          expect(payload.entries).toEqual([entry]);
        }
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  },
);

test("exact link paths outside the folder, including its parent and a sibling, resolve to nothing", async () => {
  const directory = realpathSync.native(mkdtempSync(join(tmpdir(), "folder-search-")));
  try {
    const cwd = join(directory, "workspace");
    mkdirSync(cwd);
    mkdirSync(join(directory, "workspace-other"));
    writeFileSync(join(directory, "workspace-other", "outside.txt"), "");
    const search = folderSearch(async () => []);
    for (const query of [
      "./..",
      "../workspace-other/outside.txt",
      join(directory, "workspace-other", "outside.txt"),
    ]) {
      const payload = await search({
        cwd,
        query,
        matchMode: "suffix",
        includeFiles: true,
        includeDirectories: true,
        limit: 1,
      });
      expect(payload.entries).toEqual([]);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

// The app reads the host's home off a `~` search (Add project expands a typed `~/...` path against it,
// because the daemon refuses a `~` spelling when a folder is opened): with no folder to search, the
// daemon lists its home folder's own folders as absolute `<home>/<name>` paths, and lists nothing for
// a blank query (the home search is explicit).
test("a ~ search with no folder lists the home folder's own folders as absolute paths; a blank search lists nothing", async () => {
  const home = realpathSync.native(mkdtempSync(join(tmpdir(), "home-search-")));
  const previousHome = process.env.HOME;
  try {
    for (const name of ["coding", "notes", ".config", "Library"]) mkdirSync(join(home, name));
    writeFileSync(join(home, "todo.txt"), "");
    process.env.HOME = home;
    const search = folderSearch(async () => []);
    const folders = { includeFiles: false, includeDirectories: true };
    const listed = await search({ query: "~", ...folders, limit: 8 });
    expect(listed.entries).toEqual([
      { path: join(home, "coding"), kind: "directory" },
      { path: join(home, "notes"), kind: "directory" },
    ]);
    expect((await search({ query: "~", ...folders, limit: 1 })).entries).toEqual([
      { path: join(home, "coding"), kind: "directory" },
    ]);
    expect((await search({ query: "", ...folders, limit: 8 })).entries).toEqual([]);
  } finally {
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    rmSync(home, { recursive: true, force: true });
  }
});
