import { runNodeFixture } from "../test-utils/node-fixture.js";

const loggerModuleUrl = new URL("../server/logger.ts", import.meta.url).href;
import { spawn, type ChildProcess } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";

import {
  searchDirectoryEntries as searchAbsolute,
  type DirectorySuggestionEntry,
  type SearchDirectoryEntriesOptions,
} from "./directory-suggestions.js";
import { removeAfter } from "../../../../test-utils/remove-after.js";

// The search returns absolute paths; most cases read shorter relative to their root.
async function searchDirectoryEntries(
  options: SearchDirectoryEntriesOptions & { relative?: boolean },
): Promise<DirectorySuggestionEntry[]> {
  const entries = await searchAbsolute(options);
  if (!options.relative) return entries;
  const root = realpathSync.native(path.resolve(options.root));
  return entries.map(({ kind, path: entryPath }) => ({
    kind,
    path: path.relative(root, entryPath).split(path.sep).join("/") || ".",
  }));
}

const filesystemRootDirectoryName = "usr";
async function searchAbsoluteDirectoryPaths(options: {
  homeDir: string;
  query: string;
  limit?: number;
  maxDepth?: number;
  maxDirectoriesScanned?: number;
}): Promise<string[]> {
  const entries = await searchDirectoryEntries({
    root: options.homeDir,
    query: options.query,
    includeDirectories: true,
    includeFiles: false,
    rootAliases: ["~"],
    limit: options.limit,
    maxDepth: options.maxDepth,
    maxEntriesScanned: options.maxDirectoriesScanned,
    confidentResultScanThreshold: 5_000,
  });
  return entries.map((entry) => entry.path);
}

describe("searchDirectoryEntries", () => {
  let configuredSearchRoot: string;
  let searchRoot: string;

  beforeEach(() => {
    configuredSearchRoot = mkdtempSync(path.join(tmpdir(), "directory-search-"));
    searchRoot = realpathSync.native(configuredSearchRoot);
    mkdirSync(path.join(searchRoot, "projects", "hoorse-desktop"), { recursive: true });
    mkdirSync(path.join(searchRoot, "src", "components"), { recursive: true });
    mkdirSync(path.join(searchRoot, ".hidden", "secret"), { recursive: true });
    writeFileSync(path.join(searchRoot, "src", "components", "message-renderer.tsx"), "");
  });

  afterEach(() => {
    rmSync(searchRoot, { recursive: true, force: true });
  });

  it("applies result paths and entry kinds as parameters of one search", async () => {
    const directories = await searchDirectoryEntries({
      root: configuredSearchRoot,
      query: "pso",
      includeFiles: false,
      includeDirectories: true,
    });
    const files = await searchDirectoryEntries({
      root: searchRoot,
      query: "msgrndr",
      relative: true,
      includeFiles: true,
      includeDirectories: false,
    });

    expect({ directories, files }).toEqual({
      directories: [
        {
          path: path.join(searchRoot, "projects", "hoorse-desktop"),
          kind: "directory",
        },
      ],
      files: [
        {
          path: "src/components/message-renderer.tsx",
          kind: "file",
        },
      ],
    });
  });

  it("browses the root only through an explicit alias, never for a blank query", async () => {
    const common = {
      root: searchRoot,
      relative: true,
      includeFiles: false,
      includeDirectories: true,
      rootAliases: ["~"],
    };
    await expect(searchDirectoryEntries({ ...common, query: "" })).resolves.toEqual([]);
    await expect(searchDirectoryEntries({ ...common, query: "~" })).resolves.toEqual([
      { path: "projects", kind: "directory" },
      { path: "src", kind: "directory" },
    ]);
  });

  it("matches rooted queries against the full path at any depth", async () => {
    mkdirSync(path.join(searchRoot, "nested", "pso-global"), { recursive: true });
    mkdirSync(path.join(searchRoot, "pso-root"), { recursive: true });
    const absoluteQuery = path.join(configuredSearchRoot, "pso");

    const common = {
      root: configuredSearchRoot,
      relative: true,
      includeFiles: false,
      includeDirectories: true,
      rootAliases: ["~"],
    };
    const expected: DirectorySuggestionEntry[] = [
      { path: "pso-root", kind: "directory" },
      { path: "nested/pso-global", kind: "directory" },
      { path: "projects/hoorse-desktop", kind: "directory" },
    ];

    await expect(searchDirectoryEntries({ ...common, query: "~/pso" })).resolves.toEqual(expected);
    await expect(searchDirectoryEntries({ ...common, query: "./pso" })).resolves.toEqual(expected);
    await expect(searchDirectoryEntries({ ...common, query: absoluteQuery })).resolves.toEqual(
      expected,
    );
  });

  it("browses an absolute root and an absolute directory ending in a separator", async () => {
    const common = {
      root: configuredSearchRoot,
      relative: true,
      includeFiles: false,
      includeDirectories: true,
    };
    const rootEntries = await searchDirectoryEntries({ ...common, query: configuredSearchRoot });
    const projectEntries = await searchDirectoryEntries({
      ...common,
      query: `${path.join(configuredSearchRoot, "projects")}${path.sep}`,
    });

    expect({ rootEntries, projectEntries }).toEqual({
      rootEntries: [
        { path: "projects", kind: "directory" },
        { path: "src", kind: "directory" },
      ],
      projectEntries: [
        { path: "projects", kind: "directory" },
        { path: "projects/hoorse-desktop", kind: "directory" },
      ],
    });
  });

  it("anchors single-segment absolute queries when the search root is a filesystem root", async () => {
    const filesystemRoot = path.parse(searchRoot).root;
    const exactPath = path.join(filesystemRoot, filesystemRootDirectoryName);
    const incompletePath = exactPath.slice(0, -1);
    const common = {
      root: filesystemRoot,
      includeFiles: false,
      includeDirectories: true,
      limit: 5,
    };

    await expect(searchDirectoryEntries({ ...common, query: incompletePath })).resolves.toEqual([]);

    const exactEntries = await searchDirectoryEntries({ ...common, query: exactPath });
    expect(exactEntries[0]).toEqual({ path: exactPath, kind: "directory" });
    expect(
      exactEntries.every(
        (entry) => entry.path === exactPath || entry.path.startsWith(`${exactPath}${path.sep}`),
      ),
    ).toBe(true);
  });

  it("does not return entries below the configured traversal depth", async () => {
    await expect(
      searchDirectoryEntries({
        root: searchRoot,
        query: "message-renderer",
        relative: true,
        includeFiles: true,
        includeDirectories: false,
        maxDepth: 2,
      }),
    ).resolves.toEqual([]);
  });

  it("does not spend the scan budget on excluded entry kinds", async () => {
    const budgetRoot = path.join(searchRoot, "kind-budget");
    const target = path.join(budgetRoot, "z-projects", "hoorse-target");
    mkdirSync(target, { recursive: true });
    for (let index = 0; index < 10; index += 1) {
      writeFileSync(path.join(budgetRoot, `a-noise-${index}.txt`), "");
    }

    await expect(
      searchDirectoryEntries({
        root: budgetRoot,
        query: "hoorse-target",
        relative: true,
        includeFiles: false,
        includeDirectories: true,
        maxEntriesScanned: 2,
      }),
    ).resolves.toEqual([{ path: "z-projects/hoorse-target", kind: "directory" }]);
  });

  it("applies ignored-directory policy to parent-scoped queries", async () => {
    mkdirSync(path.join(searchRoot, "node_modules"));

    await expect(
      searchDirectoryEntries({
        root: searchRoot,
        query: "./node",
        relative: true,
        includeFiles: false,
        includeDirectories: true,
      }),
    ).resolves.toEqual([]);
  });

  it("does not traverse dependency, environment, or build-output directories", async () => {
    const ignoredNames = [
      "node_modules",
      "venv",
      "env",
      "virtualenv",
      "dist",
      "build",
      "target",
      "out",
      "coverage",
      "vendor",
      "__pycache__",
      ".git",
    ];
    for (const name of ignoredNames) {
      const ignoredTarget = path.join(searchRoot, name, "search-target.ts");
      mkdirSync(path.dirname(ignoredTarget), { recursive: true });
      writeFileSync(ignoredTarget, "");
    }
    const visibleTarget = path.join(searchRoot, "src", "search-target.ts");
    writeFileSync(visibleTarget, "");

    await expect(
      searchDirectoryEntries({
        root: searchRoot,
        query: "search-target.ts",
        relative: true,
        includeFiles: true,
        includeDirectories: false,
      }),
    ).resolves.toEqual([{ path: "src/search-target.ts", kind: "file" }]);
  });

  it("checks symlink children against each search root", async () => {
    const narrowRoot = path.join(searchRoot, "narrow");
    const outsideNarrowRoot = path.join(searchRoot, "outside");
    mkdirSync(narrowRoot, { recursive: true });
    mkdirSync(path.join(outsideNarrowRoot, "leaked-child"), { recursive: true });
    symlinkSync(outsideNarrowRoot, path.join(narrowRoot, "outside-link"));

    await searchDirectoryEntries({
      root: searchRoot,
      query: "leaked-child",
      includeFiles: false,
      includeDirectories: true,
    });

    await expect(
      searchDirectoryEntries({
        root: narrowRoot,
        query: "outside",
        relative: true,
        includeFiles: false,
        includeDirectories: true,
      }),
    ).resolves.toEqual([]);
  });

  it("rechecks a symlink after its target changes", async () => {
    const narrowRoot = path.join(searchRoot, "retargeted-link-root");
    const insideTarget = path.join(narrowRoot, "inside");
    const outsideTarget = path.join(searchRoot, "retargeted-link-outside");
    const link = path.join(narrowRoot, "project-link");
    mkdirSync(insideTarget, { recursive: true });
    mkdirSync(outsideTarget, { recursive: true });
    symlinkSync(insideTarget, link);

    await expect(
      searchDirectoryEntries({
        root: narrowRoot,
        query: "project-link",
        relative: true,
        includeFiles: false,
        includeDirectories: true,
      }),
    ).resolves.toEqual([{ path: "project-link", kind: "directory" }]);

    unlinkSync(link);
    symlinkSync(outsideTarget, link);

    await expect(
      searchDirectoryEntries({
        root: narrowRoot,
        query: "project-link",
        relative: true,
        includeFiles: false,
        includeDirectories: true,
      }),
    ).resolves.toEqual([]);
  });

  it("finds a child created between searches", async () => {
    const dynamicRoot = path.join(searchRoot, "dynamic-root");
    mkdirSync(dynamicRoot);

    await expect(
      searchDirectoryEntries({
        root: dynamicRoot,
        query: "fresh-project",
        relative: true,
        includeFiles: false,
        includeDirectories: true,
      }),
    ).resolves.toEqual([]);

    mkdirSync(path.join(dynamicRoot, "fresh-project"));

    await expect(
      searchDirectoryEntries({
        root: dynamicRoot,
        query: "fresh-project",
        relative: true,
        includeFiles: false,
        includeDirectories: true,
      }),
    ).resolves.toEqual([{ path: "fresh-project", kind: "directory" }]);
  });
});

describe("absolute directory-path configuration", () => {
  let tempRoot: string;
  let homeDir: string;

  beforeEach(() => {
    tempRoot = realpathSync.native(mkdtempSync(path.join(tmpdir(), "directory-suggestions-")));
    homeDir = path.join(tempRoot, "home");
    mkdirSync(homeDir, { recursive: true });

    mkdirSync(path.join(homeDir, "projects", "hoorse"), { recursive: true });
    mkdirSync(path.join(homeDir, "projects", "playground"), { recursive: true });
    mkdirSync(path.join(homeDir, "documents", "plans"), { recursive: true });
    mkdirSync(path.join(homeDir, ".hidden", "cache"), { recursive: true });
    writeFileSync(path.join(homeDir, "projects", "README.md"), "not a directory\n");
  });

  afterEach(() => {
    rmSync(tempRoot, { recursive: true, force: true });
  });

  it("does not inspect directories when the scan budget is zero", async () => {
    await expect(
      searchAbsoluteDirectoryPaths({
        homeDir,
        query: "documents",
        limit: 10,
        maxDirectoriesScanned: 0,
      }),
    ).resolves.toEqual([]);
  });

  it("shares the scan budget fairly between nested sibling branches", async () => {
    const budgetHome = path.join(tempRoot, "nested-budget-home");
    const projectPath = path.join(budgetHome, "work", "client", "team", "hoorse-desktop");
    mkdirSync(projectPath, { recursive: true });
    for (let index = 0; index < 10; index += 1) {
      mkdirSync(
        path.join(budgetHome, "work", "archive", `noise-${index.toString().padStart(2, "0")}`),
        { recursive: true },
      );
    }

    const results = await searchAbsoluteDirectoryPaths({
      homeDir: budgetHome,
      query: "hoorse-desktop",
      limit: 10,
      maxDirectoriesScanned: 8,
    });

    expect(results.map((result) => realpathSync.native(result))).toEqual([
      realpathSync.native(projectPath),
    ]);
  });

  it("does not let a queued symlink hide the direct project branch", async () => {
    const symlinkHome = path.join(tempRoot, "symlink-budget-home");
    const projectRoot = path.join(symlinkHome, "b-projects", "project-root");
    const projectPath = path.join(projectRoot, "hoorse-desktop");
    const noisyBranch = path.join(symlinkHome, "a-noisy");
    mkdirSync(projectPath, { recursive: true });
    for (let index = 0; index < 10; index += 1) {
      mkdirSync(path.join(noisyBranch, `noise-${index.toString().padStart(2, "0")}`), {
        recursive: true,
      });
    }
    // The alias is intentionally queued behind the noise. Discovery must not
    // reserve its target before the direct b-projects branch gets a turn.
    symlinkSync(projectRoot, path.join(noisyBranch, "zz-target-link"));

    const results = await searchAbsoluteDirectoryPaths({
      homeDir: symlinkHome,
      query: "hoorse-desktop",
      limit: 10,
      maxDirectoriesScanned: 6,
    });

    expect(results.map((result) => realpathSync.native(result))).toEqual([
      realpathSync.native(projectPath),
    ]);
  });

  it("follows visible directory symlinks that stay inside home", async () => {
    const symlinkHome = path.join(tempRoot, "internal-symlink-home");
    const projectPath = path.join(symlinkHome, ".linked", "project-root", "hoorse-desktop");
    mkdirSync(projectPath, { recursive: true });
    symlinkSync(path.dirname(projectPath), path.join(symlinkHome, "linked-project"));

    const results = await searchAbsoluteDirectoryPaths({
      homeDir: symlinkHome,
      query: "pso",
      limit: 10,
    });

    expect(results.map((result) => realpathSync.native(result))).toEqual([
      realpathSync.native(projectPath),
    ]);
  });

  it("matches the visible name of a directory symlink", async () => {
    const symlinkHome = path.join(tempRoot, "visible-symlink-home");
    const projectsPath = path.join(symlinkHome, "projects");
    const targetPath = path.join(symlinkHome, "work", "current");
    const visibleProjectPath = path.join(projectsPath, "hoorse");
    mkdirSync(projectsPath, { recursive: true });
    mkdirSync(targetPath, { recursive: true });
    symlinkSync(targetPath, visibleProjectPath);

    const results = await searchAbsoluteDirectoryPaths({
      homeDir: symlinkHome,
      query: "hoorse",
      limit: 10,
    });

    expect(results).toContain(visibleProjectPath);
  });

  it("keeps scanning past weak fuzzy matches for a stronger late result", async () => {
    const largeHome = path.join(tempRoot, "large-home");
    const exactMatchPath = path.join(largeHome, "pso");
    for (let index = 0; index < 8; index += 1) {
      mkdirSync(
        path.join(largeHome, `a-${index.toString().padStart(2, "0")}-project-search-output`),
        { recursive: true },
      );
    }
    mkdirSync(exactMatchPath);

    const results = await searchDirectoryEntries({
      root: largeHome,
      query: "pso",
      includeFiles: false,
      includeDirectories: true,
      limit: 1,
      maxEntriesScanned: 20,
      confidentResultScanThreshold: 5,
    });

    expect(results).toEqual([{ path: exactMatchPath, kind: "directory" }]);
  });

  it("prioritizes partial matches that appear earlier in the path", async () => {
    const earlierPath = path.join(homeDir, "farofoo");
    const laterPath = path.join(homeDir, "x", "y", "farofoo");
    mkdirSync(earlierPath, { recursive: true });
    mkdirSync(laterPath, { recursive: true });

    const results = await searchAbsoluteDirectoryPaths({
      homeDir,
      query: "arofo",
      limit: 30,
    });

    const resolvedResults = results.map((result) => realpathSync.native(result));
    const earlierIndex = resolvedResults.indexOf(realpathSync.native(earlierPath));
    const laterIndex = resolvedResults.indexOf(realpathSync.native(laterPath));
    expect(earlierIndex).toBeGreaterThanOrEqual(0);
    expect(laterIndex).toBeGreaterThanOrEqual(0);
    expect(earlierIndex).toBeLessThan(laterIndex);
  });
});

describe("home search with excluded discovery paths", () => {
  let homeDir: string;
  let libraryDir: string;

  beforeEach(() => {
    homeDir = realpathSync.native(mkdtempSync(path.join(tmpdir(), "directory-excluded-")));
    libraryDir = path.join(homeDir, "Library");
    mkdirSync(path.join(libraryDir, "sub", "match-me"), { recursive: true });
    mkdirSync(path.join(homeDir, "projects", "other"), { recursive: true });
  });

  afterEach(() => {
    rmSync(homeDir, { recursive: true, force: true });
  });

  function searchHome(query: string) {
    return searchDirectoryEntries({
      root: homeDir,
      query,
      includeDirectories: true,
      includeFiles: false,
      rootAliases: ["~"],
      confidentResultScanThreshold: 5_000,
      excludedDiscoveryPaths: [libraryDir],
    }).then((entries) => entries.map((entry) => entry.path));
  }

  it("does not discover entries inside an excluded path", async () => {
    await expect(searchHome("match")).resolves.toEqual([]);
    await expect(searchHome("~")).resolves.toEqual([path.join(homeDir, "projects")]);
  });

  it("excludes by path, so a nested directory with the same name is still discovered", async () => {
    const nested = path.join(homeDir, "projects", "game", "Library", "match-me");
    mkdirSync(nested, { recursive: true });

    await expect(searchHome("match")).resolves.toEqual([nested]);
  });

  // POSIX-only: creates and follows a symlink fixture.
  it("does not discover an excluded path through a symlink", async () => {
    symlinkSync(path.join(libraryDir, "sub"), path.join(homeDir, "link"), "dir");

    await expect(searchHome("match")).resolves.toEqual([]);
  });

  it("the home picker returns when filesystem I/O stalls", async () => {
    const moduleUrl = new URL(
      "../server/session/server-control/server-control-session.ts",
      import.meta.url,
    ).href;
    const output = await runNodeFixture(`
      import fs from "node:fs/promises";
      import { syncBuiltinESMExports } from "node:module";
      import { createLogger } from ${JSON.stringify(loggerModuleUrl)};
      const root = ${JSON.stringify(homeDir)};
      process.env.HOME = root;
      const nativeRealpath = fs.realpath;
      let release;
      const gate = new Promise(resolve => { release = resolve; });
      fs.realpath = async (...args) => {
        if (args[0] === root) { await gate; return root; }
        return nativeRealpath(...args);
      };
      syncBuiltinESMExports();
      try {
        const { ServerControlSession } = await import(${JSON.stringify(moduleUrl)});
        const messages = [];
        const session = new ServerControlSession({
          host: { emit: message => messages.push(message) }, clientId: "directory-test",
          onLifecycleIntent: null, sessionLogger: createLogger({ level: "silent" }),
        });
        const request = session.handleDirectorySuggestionsRequest({ query: "needle", requestId: "stalled", limit: 30 });
        let watchdog;
        const responded = await Promise.race([
          request.then(() => true),
          new Promise(resolve => { watchdog = setTimeout(() => resolve(false), 4_000); }),
        ]);
        clearTimeout(watchdog);
        release(); await request;
        process.stdout.write(JSON.stringify({ responded, entries: messages[0].payload.entries, error: messages[0].payload.error }));
      } finally { release(); fs.realpath = nativeRealpath; syncBuiltinESMExports(); }
    `);
    expect(JSON.parse(output)).toEqual({ responded: true, entries: [], error: null });
  }, 10_000);

  it("macOS home discovery skips protected folders but explicit paths still resolve", async () => {
    for (const name of ["Desktop", "Documents", "Downloads"])
      mkdirSync(path.join(homeDir, name, "private-needle"), { recursive: true });
    mkdirSync(path.join(homeDir, "projects", "public-needle"));
    const moduleUrl = new URL(
      "../server/session/server-control/server-control-session.ts",
      import.meta.url,
    ).href;
    const output = await runNodeFixture(`
      import { createLogger } from ${JSON.stringify(loggerModuleUrl)};
      process.env.HOME = ${JSON.stringify(homeDir)};
      Object.defineProperty(process, "platform", { value: "darwin" });
      const { ServerControlSession } = await import(${JSON.stringify(moduleUrl)});
      const messages = [];
      const session = new ServerControlSession({
        host: { emit: message => messages.push(message) }, clientId: "directory-test",
        onLifecycleIntent: null, sessionLogger: createLogger({ level: "silent" }),
      });
      for (const query of ["needle", "~/Desktop/private-needle"])
        await session.handleDirectorySuggestionsRequest({ query, requestId: query, limit: 30 });
      process.stdout.write(JSON.stringify(messages));
    `);
    const responses = JSON.parse(output);
    expect(responses).toHaveLength(2);
    expect(responses[0].payload.entries.map((entry: { path: string }) => entry.path)).toEqual([
      path.join(homeDir, "projects", "public-needle"),
    ]);
    expect(responses[1].payload.entries[0].path).toBe(
      path.join(homeDir, "Desktop", "private-needle"),
    );
  });

  // macOS asks the user before a process opens Desktop, Documents or Downloads, and Bun's
  // `realpath` opens its path. A search that resolved those folders to exclude them raised the
  // prompts, and every search behind a prompt nobody answered came back empty at its deadline.
  it("a home search never touches the protected folders it skips", async () => {
    const protectedNames = ["Desktop", "Documents", "Downloads", "Library"];
    for (const name of protectedNames)
      mkdirSync(path.join(homeDir, name, "private-needle"), { recursive: true });
    mkdirSync(path.join(homeDir, "projects", "public-needle"));
    const moduleUrl = new URL(
      "../server/session/server-control/server-control-session.ts",
      import.meta.url,
    ).href;
    const output = await runNodeFixture(`
      import fs from "node:fs/promises";
      import { syncBuiltinESMExports } from "node:module";
      import { createLogger } from ${JSON.stringify(loggerModuleUrl)};
      process.env.HOME = ${JSON.stringify(homeDir)};
      const touched = [];
      for (const name of ["realpath", "stat", "lstat", "readdir", "open", "opendir", "access"]) {
        const native = fs[name];
        fs[name] = (...args) => { touched.push(String(args[0])); return native(...args); };
      }
      syncBuiltinESMExports();
      const { ServerControlSession } = await import(${JSON.stringify(moduleUrl)});
      const messages = [];
      const session = new ServerControlSession({
        host: { emit: message => messages.push(message) }, clientId: "directory-test",
        onLifecycleIntent: null, sessionLogger: createLogger({ level: "silent" }),
      });
      for (const query of ["needle", "~", "~/projects/pub"])
        await session.handleDirectorySuggestionsRequest({ query, requestId: query, limit: 30 });
      process.stdout.write(JSON.stringify({ touched, messages }));
    `);
    const { touched, messages } = JSON.parse(output);
    // The searches ran, and read the home folder...
    expect(
      messages.map((message: { payload: { error: unknown } }) => message.payload.error),
    ).toEqual([null, null, null]);
    expect(messages[0].payload.entries.map((entry: { path: string }) => entry.path)).toEqual([
      path.join(homeDir, "projects", "public-needle"),
    ]);
    expect(touched).toContain(homeDir);
    // ...without ever naming a protected folder.
    const protectedRoots = protectedNames.map((name) => path.join(homeDir, name));
    const inProtected = (target: string) =>
      protectedRoots.some((root) => target === root || target.startsWith(root + path.sep));
    expect(touched.filter(inProtected)).toEqual([]);
  });
  it("resolves an exact typed path inside an excluded path", async () => {
    await expect(searchHome("~/Library/sub/match-me")).resolves.toEqual([
      path.join(libraryDir, "sub", "match-me"),
    ]);
  });

  it("lists one level when browsing inside an excluded path", async () => {
    await expect(searchHome("~/Library/")).resolves.toEqual([
      libraryDir,
      path.join(libraryDir, "sub"),
    ]);
    await expect(searchHome("~/Library/su")).resolves.toEqual([path.join(libraryDir, "sub")]);
  });
});

describe("rooted queries with a typed parent", () => {
  let homeDir: string;

  beforeEach(() => {
    homeDir = realpathSync.native(mkdtempSync(path.join(tmpdir(), "directory-typed-parent-")));
    mkdirSync(path.join(homeDir, "Developer", "pasta"), { recursive: true });
    mkdirSync(path.join(homeDir, "Archive", "Developer", "pasta"), { recursive: true });
  });

  afterEach(() => {
    rmSync(homeDir, { recursive: true, force: true });
  });

  it("walks only under the typed parent when it exists", async () => {
    await expect(
      searchAbsoluteDirectoryPaths({ homeDir, query: "~/Developer/pas" }),
    ).resolves.toEqual([path.join(homeDir, "Developer", "pasta")]);
  });

  it("returns the filesystem spelling for an exact entry, search and browse", async () => {
    const moduleUrl = new URL("./directory-suggestions.ts", import.meta.url).href;
    const output = await runNodeFixture(`
      import fs from "node:fs/promises";
      import { syncBuiltinESMExports } from "node:module";
      import path from "node:path";
      const root = ${JSON.stringify(homeDir)};
      const nativeRealpath = fs.realpath;
      const nativeLstat = fs.lstat;
      // Model a case-insensitive volume without conflating a case alias with a symlink.
      const onDisk = (entry) => path.join(root, ...path.relative(root, entry).split(path.sep)
        .map((part) => part === "developer" ? "Developer" : part === "PASTA" ? "pasta" : part));
      fs.realpath = (entry) => nativeRealpath(onDisk(entry));
      fs.lstat = (entry) => nativeLstat(onDisk(entry));
      syncBuiltinESMExports();
      try {
        const { searchDirectoryEntries } = await import(${JSON.stringify(moduleUrl)});
        const results = [];
        for (const query of ["~/developer/PASTA", "~/developer/pas", "~/developer/"]) {
          const entries = await searchDirectoryEntries({
            root, query, rootAliases: ["~"],
          });
          results.push(entries.map((entry) => entry.path));
        }
        process.stdout.write(JSON.stringify(results));
      } finally { fs.realpath = nativeRealpath; fs.lstat = nativeLstat; syncBuiltinESMExports(); }
    `);
    const parent = path.join(homeDir, "Developer");
    const child = path.join(parent, "pasta");
    expect(JSON.parse(output)).toEqual([[child], [child], [parent, child]]);
  });

  it.each(["~/developer/pas", "~/developer/pasta", "~/developer/"])(
    "keeps a case-only symlink in %s",
    async (query) => {
      const link = path.join(homeDir, "developer");
      if (existsSync(link)) return;
      symlinkSync(path.join(homeDir, "Developer"), link, "junction");
      const child = path.join(link, "pasta");
      const expected = query.endsWith("/") ? [link, child] : [child];
      await expect(searchAbsoluteDirectoryPaths({ homeDir, query })).resolves.toEqual(expected);
    },
  );

  it("preserves a symlink under a case-distinct parent", async () => {
    const parent = path.join(homeDir, "developer");
    if (existsSync(parent)) return;
    const target = path.join(homeDir, "Developer", "pasta");
    const link = path.join(parent, "pasta");
    mkdirSync(parent);
    mkdirSync(path.join(target, "child"));
    symlinkSync(target, link, "junction");

    await expect(
      searchAbsoluteDirectoryPaths({ homeDir, query: "~/developer/pasta", limit: 1 }),
    ).resolves.toEqual([link]);
    await expect(
      searchAbsoluteDirectoryPaths({ homeDir, query: "~/developer/pasta/ch" }),
    ).resolves.toEqual([path.join(link, "child")]);
  });

  it("matches the whole tree when the typed parent does not exist", async () => {
    await expect(searchAbsoluteDirectoryPaths({ homeDir, query: "~/Devel/pas" })).resolves.toEqual([
      path.join(homeDir, "Developer", "pasta"),
      path.join(homeDir, "Archive", "Developer", "pasta"),
    ]);
  });

  it("returns the typed directory first", async () => {
    mkdirSync(path.join(homeDir, "Developer", "pasta-extra"));

    const results = await searchAbsoluteDirectoryPaths({ homeDir, query: "~/Developer/pasta" });

    expect(results[0]).toBe(path.join(homeDir, "Developer", "pasta"));
  });
});

describe("typed path search reads only the typed parent", () => {
  let homeDir: string;
  let parentDir: string;

  beforeEach(() => {
    homeDir = realpathSync.native(mkdtempSync(path.join(tmpdir(), "directory-typed-fast-")));
    parentDir = path.join(homeDir, "parent");
    mkdirSync(path.join(parentDir, "z-target"), { recursive: true });
    for (let noise = 0; noise < 30; noise += 1) {
      const noiseDir = path.join(parentDir, `a-noise-${noise}`);
      mkdirSync(noiseDir);
      for (let leaf = 0; leaf < 150; leaf += 1) {
        mkdirSync(path.join(noiseDir, `leaf-${leaf}`));
      }
    }
  });

  afterEach(() => {
    rmSync(homeDir, { recursive: true, force: true });
  });

  it("lists the typed parent's children instead of walking its subtree", async () => {
    const moduleUrl = new URL(
      "../server/session/server-control/server-control-session.ts",
      import.meta.url,
    ).href;
    const output = await runNodeFixture(`
      import fs from "node:fs/promises";
      import { syncBuiltinESMExports } from "node:module";
      import { createLogger } from ${JSON.stringify(loggerModuleUrl)};
      const home = ${JSON.stringify(homeDir)};
      const parent = ${JSON.stringify(parentDir)};
      process.env.HOME = home;
      const nativeReaddir = fs.readdir;
      let reads = 0;
      fs.readdir = (...args) => { reads++; return nativeReaddir(...args); };
      syncBuiltinESMExports();
      try {
        const { ServerControlSession } = await import(${JSON.stringify(moduleUrl)});
        const messages = [];
        const session = new ServerControlSession({
          host: { emit: message => messages.push(message) }, clientId: "typed-path-test",
          onLifecycleIntent: null, sessionLogger: createLogger({ level: "silent" }),
        });
        const searches = [];
        for (const request of [
          { query: "~/parent/z-target", requestId: "tilde" },
          { cwd: parent + "/", query: "z-target", requestId: "absolute" },
        ]) {
          reads = 0;
          await session.handleDirectorySuggestionsRequest({ type: "directory_suggestions_request", limit: 30, includeDirectories: true, includeFiles: false, ...request });
          const reply = messages.pop();
          searches.push({ reads, entries: reply.payload.entries, error: reply.payload.error });
        }
        process.stdout.write(JSON.stringify(searches));
      } finally { fs.readdir = nativeReaddir; syncBuiltinESMExports(); }
    `);
    const [tilde, absolute] = JSON.parse(output);
    expect(tilde.entries).toEqual([{ path: path.join(parentDir, "z-target"), kind: "directory" }]);
    expect(tilde.error).toBeNull();
    expect(tilde.reads).toBeLessThanOrEqual(2);
    expect(absolute.entries).toEqual([{ path: "z-target", kind: "directory" }]);
    expect(absolute.error).toBeNull();
    expect(absolute.reads).toBeLessThanOrEqual(2);
  }, 30_000);
});

interface SearchProcessExit {
  code: number | null;
  signal: string | null;
}

interface SearchProcess {
  child: ChildProcess;
  exited: Promise<SearchProcessExit>;
}

// Reading a tree is cheap; re-deriving each entry's path state is not. A scan that asks whether
// every ancestor of every entry is inside the root costs multiples of the read and is what made
// large home directories exceed the client request timeout.
describe("home-tree scan cost", () => {
  const DEPTH = 8;
  const CHAINS = 40;
  let scanRoot: string;
  let searchProcess: SearchProcess | null = null;

  beforeEach(() => {
    scanRoot = realpathSync.native(mkdtempSync(path.join(tmpdir(), "directory-scan-cost-")));
    for (let chain = 0; chain < CHAINS; chain += 1) {
      const segments: string[] = [];
      for (let level = 0; level < DEPTH; level += 1)
        segments.push(level === DEPTH - 1 ? "matching-leaf" : `c${chain}l${level}`);
      mkdirSync(path.join(scanRoot, ...segments), { recursive: true });
    }
  });

  afterEach(async () => {
    try {
      if (searchProcess) {
        searchProcess.child.kill();
        await searchProcess.exited;
      }
    } finally {
      searchProcess = null;
      rmSync(scanRoot, { recursive: true, force: true });
    }
  });

  // Nothing matches, so the scan walks the whole tree instead of stopping at a confident result.
  function scanWholeTree(query = "nomatch") {
    return searchAbsoluteDirectoryPaths({
      homeDir: scanRoot,
      query,
      limit: 100,
      maxDepth: DEPTH + 4,
    });
  }

  // Creating the 27,000-directory fixture alone takes about 20 s on Windows
  // runners under parallel load, and it has crossed the default 30 s deadline.
  // The heap bound is enforced by the child's --max-old-space-size and its own
  // 20 s timeout, so the test deadline only has to cover fixture setup.
  it("finishes overlapping broad-tree searches within a bounded heap", async () => {
    const broadRoot = path.join(scanRoot, "broad");
    mkdirSync(broadRoot);
    for (let branch = 0; branch < 30; branch += 1) {
      const branchRoot = path.join(broadRoot, `branch-${branch}`);
      mkdirSync(branchRoot);
      for (let group = 0; group < 30; group += 1) {
        const groupRoot = path.join(branchRoot, `group-${group}`);
        mkdirSync(groupRoot);
        for (let leaf = 0; leaf < 30; leaf += 1) {
          mkdirSync(path.join(groupRoot, `leaf-${leaf}`));
        }
      }
    }
    // A smaller real tree and explicit heap budget keep the million-directory repro cheap in CI.
    const moduleUrl = new URL("./directory-suggestions.ts", import.meta.url).href;
    const source = `
      const { searchDirectoryEntries } = await import(${JSON.stringify(moduleUrl)});
      const results = await Promise.all(Array.from({ length: 14 }, (_, index) =>
        searchDirectoryEntries({
          root: ${JSON.stringify(broadRoot)},
          query: "z".repeat(index + 1),
          includeFiles: false,
          includeDirectories: true,
          rootAliases: ["~"],
          confidentResultScanThreshold: 5000,
          maxEntriesScanned: 2000,
          limit: 30,
        })
      ));
      process.stdout.write(JSON.stringify(results));
    `;
    const child = spawn(
      "node",
      [
        "--max-old-space-size=128",
        "--conditions=source",
        "--import",
        "tsx",
        "--input-type=module",
        "--eval",
        source,
      ],
      { stdio: ["ignore", "pipe", "pipe"], timeout: 20_000 },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    const exited = new Promise<SearchProcessExit>((resolve, reject) => {
      child.on("error", reject);
      child.on("close", (code, signal) => resolve({ code, signal }));
    });
    searchProcess = { child, exited };
    const exit = await exited;
    expect({ ...exit, outOfMemory: stderr.includes("heap out of memory") }).toEqual({
      code: 0,
      signal: null,
      outOfMemory: false,
    });
    expect(JSON.parse(stdout)).toEqual(Array.from({ length: 14 }, () => []));
  }, 120_000);

  it("finds deep matching descendants in a tree with no symlinks", async () => {
    const result = await scanWholeTree("matching-leaf");
    const expected: string[] = [];
    for (let chain = 0; chain < CHAINS; chain++) {
      const parts = Array.from({ length: DEPTH }, (_, level) =>
        level === DEPTH - 1 ? "matching-leaf" : `c${chain}l${level}`,
      );
      expected.push(path.join(scanRoot, ...parts));
    }
    expect(result.toSorted()).toEqual(expected.toSorted());
  });

  it("excludes matching descendants outside the root behind a symlink", async () => {
    const outside = realpathSync.native(mkdtempSync(path.join(tmpdir(), "directory-scan-away-")));
    using _removal = removeAfter(outside);
    mkdirSync(path.join(outside, "escape-match"));
    symlinkSync(outside, path.join(scanRoot, "escape"), "dir");
    expect(await scanWholeTree("escape-match")).toEqual([]);
  });
});

// Every pending fs call holds one of the threads in Bun's shared work pool (one per core). A read that
// never returns, such as one on a hung network mount, keeps its thread, so searches that pile up
// while the user types must not be able to take every thread from the rest of the daemon.
describe("filesystem threads held by concurrent searches", () => {
  const SEARCHES = 8;
  let scanRoot: string;

  beforeEach(() => {
    scanRoot = realpathSync.native(mkdtempSync(path.join(tmpdir(), "directory-scan-threads-")));
    for (let index = 0; index < SEARCHES; index++) {
      for (let branch = 0; branch < 20; branch++) {
        mkdirSync(path.join(scanRoot, `s${index}`, `b${branch}`, "inner", "leaf"), {
          recursive: true,
        });
      }
    }
  });

  afterEach(() => {
    rmSync(scanRoot, { recursive: true, force: true });
  });

  async function peakPendingFilesystemRequests(
    distinctRoots: boolean,
  ): Promise<{ blocked: number; peak: number; results: unknown[] }> {
    const moduleUrl = new URL("./directory-suggestions.ts", import.meta.url).href;
    const output = await runNodeFixture(`
      import fs from "node:fs/promises";
      import { syncBuiltinESMExports } from "node:module";
      const nativeRealpath = fs.realpath;
      let active = 0, peak = 0, released = false;
      let release;
      const gate = new Promise(resolve => { release = resolve; });
      fs.realpath = async (...args) => {
        active++; peak = Math.max(peak, active);
        try { if (!released) await gate; return await nativeRealpath(...args); }
        finally { active--; }
      };
      syncBuiltinESMExports();
      try {
        const { searchDirectoryEntries } = await import(${JSON.stringify(moduleUrl)});
        const searches = Promise.all(Array.from({ length: ${SEARCHES} }, (_, index) =>
          searchDirectoryEntries({
            root: ${JSON.stringify(scanRoot)} + "/s" + (${distinctRoots} ? index : 0),
            query: "nomatch" + index, includeDirectories: true,
            includeFiles: false, 
            confidentResultScanThreshold: 5000,
          }),
        ));
        await new Promise(setImmediate);
        const blocked = active;
        released = true; release();
        const results = await searches;
        process.stdout.write(JSON.stringify({ blocked, peak, results }));
      } finally { fs.realpath = nativeRealpath; syncBuiltinESMExports(); }
    `);
    return JSON.parse(output);
  }

  it("bounds a stalled search and stops filesystem work after its deadline", async () => {
    const moduleUrl = new URL("./directory-suggestions.ts", import.meta.url).href;
    const output = await runNodeFixture(`
      import fs from "node:fs/promises";
      import { syncBuiltinESMExports } from "node:module";
      const root = ${JSON.stringify(scanRoot)};
      const nativeRealpath = fs.realpath, nativeStat = fs.stat;
      let release, stats = 0;
      const gate = new Promise(resolve => { release = resolve; });
      fs.realpath = async (...args) => {
        if (args[0] === root) { await gate; return root; }
        return nativeRealpath(...args);
      };
      fs.stat = async (...args) => {
        if (args[0] === root) stats++;
        return nativeStat(...args);
      };
      syncBuiltinESMExports();
      try {
        const { searchDirectoryEntries } = await import(${JSON.stringify(moduleUrl)});
        const search = searchDirectoryEntries({
          root, query: "nomatch", timeoutMs: 20,
        });
        let watchdog;
        const first = await Promise.race([
          search.then(entries => ({ completed: true, entries })),
          new Promise(resolve => { watchdog = setTimeout(() => resolve({ completed: false }), 250); }),
        ]);
        clearTimeout(watchdog);
        release();
        await search;
        await new Promise(setImmediate);
        process.stdout.write(JSON.stringify({ first, stats }));
      } finally {
        release(); fs.realpath = nativeRealpath; fs.stat = nativeStat; syncBuiltinESMExports();
      }
    `);
    expect(JSON.parse(output)).toEqual({ first: { completed: true, entries: [] }, stats: 0 });
  });

  it("returns results found before its deadline instead of discarding them", async () => {
    const kept = path.join(scanRoot, "kept");
    const stalled = path.join(scanRoot, "a-stalled");
    mkdirSync(kept);
    mkdirSync(stalled);
    const moduleUrl = new URL("./directory-suggestions.ts", import.meta.url).href;
    const output = await runNodeFixture(`
      import fs from "node:fs/promises";
      import { syncBuiltinESMExports } from "node:module";
      const root = ${JSON.stringify(scanRoot)};
      const stalled = ${JSON.stringify(stalled)};
      const nativeReaddir = fs.readdir;
      let release;
      const gate = new Promise(resolve => { release = resolve; });
      fs.readdir = async (...args) => {
        if (args[0] === stalled) await gate;
        return nativeReaddir(...args);
      };
      syncBuiltinESMExports();
      try {
        const { searchDirectoryEntries } = await import(${JSON.stringify(moduleUrl)});
        const entries = await searchDirectoryEntries({
          root, query: "kept", includeDirectories: true, includeFiles: false, timeoutMs: 100,
        });
        process.stdout.write(JSON.stringify(entries));
      } finally { release(); fs.readdir = nativeReaddir; syncBuiltinESMExports(); }
    `);
    expect(JSON.parse(output)).toEqual([{ path: kept, kind: "directory" }]);
  });

  it("timing out one search preserves a shared read for another search", async () => {
    const kept = path.join(scanRoot, "kept");
    mkdirSync(kept);
    const moduleUrl = new URL("./directory-suggestions.ts", import.meta.url).href;
    const output = await runNodeFixture(`
      import fs from "node:fs/promises";
      import { syncBuiltinESMExports } from "node:module";
      const root = ${JSON.stringify(scanRoot)}, nativeRealpath = fs.realpath;
      let release, calls = 0;
      const gate = new Promise(resolve => { release = resolve; });
      fs.realpath = async (...args) => {
        if (args[0] === root) { calls++; await gate; return root; }
        return nativeRealpath(...args);
      };
      syncBuiltinESMExports();
      try {
        const { searchDirectoryEntries } = await import(${JSON.stringify(moduleUrl)});
        const options = { root, query: "kept" };
        const expires = searchDirectoryEntries({ ...options, timeoutMs: 20 });
        const survives = searchDirectoryEntries(options);
        const expired = await expires;
        release();
        const entries = await survives;
        process.stdout.write(JSON.stringify({ expired, entries, calls }));
      } finally { release(); fs.realpath = nativeRealpath; syncBuiltinESMExports(); }
    `);
    expect(JSON.parse(output)).toEqual({
      expired: [],
      entries: [{ path: kept, kind: "directory" }],
      calls: 1,
    });
  });

  // The shared call is queued behind two stuck reads, so a search that gives up while it waits
  // must not cancel it for the search that is still waiting on it.
  it("cancelling one search that waits on a queued shared read leaves the other search intact", async () => {
    const [blockedA, blockedB, shared] = ["a", "b", "c"].map((name) => path.join(scanRoot, name));
    for (const directory of [blockedA, blockedB, shared]) mkdirSync(directory);
    mkdirSync(path.join(shared, "kept"));
    const moduleUrl = new URL("./directory-suggestions.ts", import.meta.url).href;
    const output = await runNodeFixture(`
      import fs from "node:fs/promises";
      import { syncBuiltinESMExports } from "node:module";
      const stuck = new Set([${JSON.stringify(blockedA)}, ${JSON.stringify(blockedB)}]);
      const shared = ${JSON.stringify(shared)}, nativeRealpath = fs.realpath;
      let release, sharedCalls = 0;
      const gate = new Promise(resolve => { release = resolve; });
      fs.realpath = async (...args) => {
        if (stuck.has(args[0])) { await gate; return args[0]; }
        if (args[0] === shared) sharedCalls++;
        return nativeRealpath(...args);
      };
      syncBuiltinESMExports();
      try {
        const { searchDirectoryEntries } = await import(${JSON.stringify(moduleUrl)});
        // Two stuck reads hold both filesystem slots.
        const holders = [...stuck].map((root) => searchDirectoryEntries({ root, query: "none" }));
        await new Promise((resolve) => setTimeout(resolve, 50));
        const expires = searchDirectoryEntries({ root: shared, query: "kept", timeoutMs: 20 });
        const survives = searchDirectoryEntries({ root: shared, query: "kept" });
        const expired = await expires;
        release();
        const entries = await survives;
        await Promise.all(holders);
        process.stdout.write(JSON.stringify({ expired, entries, sharedCalls }));
      } finally { release(); fs.realpath = nativeRealpath; syncBuiltinESMExports(); }
    `);
    expect(JSON.parse(output)).toEqual({
      expired: [],
      entries: [{ path: path.join(shared, "kept"), kind: "directory" }],
      sharedCalls: 1,
    });
  });

  it("leaves threadpool threads free for the rest of the daemon", async () => {
    const { blocked, peak, results } = await peakPendingFilesystemRequests(true);
    expect(blocked).toBeGreaterThan(0);
    expect(peak).toBeLessThanOrEqual(2);
    expect(results).toEqual(Array.from({ length: SEARCHES }, () => []));
  });

  // Searches over one tree walk it in the same order, so searches stuck on one unreadable folder
  // must hold one thread between them and leave the other for unrelated searches.
  it("shares one filesystem request among searches waiting on the same path", async () => {
    const { blocked, peak, results } = await peakPendingFilesystemRequests(false);
    expect(blocked).toBe(1);
    expect(peak).toBe(1);
    expect(results).toEqual(Array.from({ length: SEARCHES }, () => []));
  });
});
