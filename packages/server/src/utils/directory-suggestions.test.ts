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
import * as fsPromises from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it, jest, mock } from "bun:test";
import type {
  DirectorySuggestionsRequest,
  SessionOutboundMessage,
} from "@hoorse/protocol/messages";
import { createLogger } from "../server/logger.js";
import { ServerControlSession } from "../server/session/server-control/server-control-session.js";

import {
  searchDirectoryEntries as searchAbsolute,
  type DirectorySuggestionEntry,
  type SearchDirectoryEntriesOptions,
} from "./directory-suggestions.js";
import { removeAfter } from "../../../../test-utils/remove-after.js";

// node:fs/promises as loaded, before a test replaces any of its calls.
const nativeFs = { ...fsPromises };

/**
 * Runs `body` with some node:fs/promises calls replaced, then puts the real ones back. mock.module
 * rebinds the modules that imported them already: the search and the session.
 */
async function withFs<T>(
  patch: { [Name in keyof typeof nativeFs]?: (...args: never[]) => unknown },
  body: () => Promise<T>,
): Promise<T> {
  await mock.module("node:fs/promises", () => ({ ...nativeFs, ...patch }));
  try {
    return await body();
  } finally {
    await mock.module("node:fs/promises", () => nativeFs);
  }
}

/** Whether `work` settles within `ms`. */
async function settlesWithin(work: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work.then(() => true),
      new Promise<boolean>((resolve) => (timer = setTimeout(resolve, ms, false))),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

type DirectoryReply = Extract<
  SessionOutboundMessage,
  { type: "directory_suggestions_response" }
>["payload"];

/** Add project's picker in a session whose home is `home`: `ask` sends a request, `replies` holds the answers. */
function homePicker(home: string) {
  const replies: DirectoryReply[] = [];
  const session = new ServerControlSession({
    host: {
      emit: (message) => {
        if (message.type === "directory_suggestions_response") replies.push(message.payload);
      },
    },
    clientId: "directory-test",
    onLifecycleIntent: null,
    sessionLogger: createLogger({ level: "silent" }),
  });
  async function ask(request: Omit<DirectorySuggestionsRequest, "type">) {
    // The session reads HOME when it searches.
    const saved = process.env.HOME;
    process.env.HOME = home;
    try {
      await session.handleDirectorySuggestionsRequest({
        type: "directory_suggestions_request",
        ...request,
      });
    } finally {
      process.env.HOME = saved;
    }
  }
  return { ask, replies };
}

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
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    let stalled = false;
    const picker = homePicker(homeDir);
    const replies = await withFs(
      {
        realpath: async (target: string) => {
          if (target !== homeDir) return nativeFs.realpath(target);
          stalled = true;
          await gate;
          return homeDir;
        },
      },
      async () => {
        const request = picker.ask({ query: "needle", requestId: "stalled", limit: 30 });
        const responded = await settlesWithin(request, 4_000);
        release();
        await request;
        return { responded, stalled };
      },
    ).finally(release);
    expect(replies).toEqual({ responded: true, stalled: true });
    expect(picker.replies.map(({ entries, error }) => ({ entries, error }))).toEqual([
      { entries: [], error: null },
    ]);
  }, 10_000);

  it("macOS home discovery skips protected folders but explicit paths still resolve", async () => {
    for (const name of ["Desktop", "Documents", "Downloads"])
      mkdirSync(path.join(homeDir, name, "private-needle"), { recursive: true });
    mkdirSync(path.join(homeDir, "projects", "public-needle"));
    const picker = homePicker(homeDir);
    for (const query of ["needle", "~/Desktop/private-needle"])
      await picker.ask({ query, requestId: query, limit: 30 });
    const responses = picker.replies;
    expect(responses).toHaveLength(2);
    expect(responses[0].entries.map((entry) => entry.path)).toEqual([
      path.join(homeDir, "projects", "public-needle"),
    ]);
    expect(responses[1].entries[0].path).toBe(path.join(homeDir, "Desktop", "private-needle"));
  });

  // macOS asks the user before a process opens Desktop, Documents or Downloads, and Bun's
  // `realpath` opens its path. A search that resolved those folders to exclude them raised the
  // prompts, and every search behind a prompt nobody answered came back empty at its deadline.
  it("a home search never touches the protected folders it skips", async () => {
    const protectedNames = ["Desktop", "Documents", "Downloads", "Library"];
    for (const name of protectedNames)
      mkdirSync(path.join(homeDir, name, "private-needle"), { recursive: true });
    mkdirSync(path.join(homeDir, "projects", "public-needle"));
    const touched: string[] = [];
    const recorded = ["realpath", "stat", "lstat", "readdir", "open", "opendir", "access"] as const;
    const patch = Object.fromEntries(
      recorded.map((name) => [
        name,
        (...args: unknown[]) => {
          touched.push(String(args[0]));
          const result: unknown = Reflect.apply(nativeFs[name], nativeFs, args);
          return result;
        },
      ]),
    );
    const picker = homePicker(homeDir);
    await withFs(patch, async () => {
      for (const query of ["needle", "~", "~/projects/pub"])
        await picker.ask({ query, requestId: query, limit: 30 });
    });
    const messages = picker.replies;
    // The searches ran, and read the home folder...
    expect(messages.map((message) => message.error)).toEqual([null, null, null]);
    expect(messages[0].entries.map((entry) => entry.path)).toEqual([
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
    const root = homeDir;
    // Model a case-insensitive volume without conflating a case alias with a symlink.
    const spelling: Record<string, string> = { developer: "Developer", PASTA: "pasta" };
    const onDisk = (entry: string) =>
      path.join(
        root,
        ...path
          .relative(root, entry)
          .split(path.sep)
          .map((part) => spelling[part] ?? part),
      );
    async function searchEach() {
      const found: string[][] = [];
      for (const query of ["~/developer/PASTA", "~/developer/pas", "~/developer/"]) {
        const entries = await searchAbsolute({ root, query, rootAliases: ["~"] });
        found.push(entries.map(({ path: entryPath }) => entryPath));
      }
      return found;
    }
    const results = await withFs(
      {
        realpath: (entry: string) => nativeFs.realpath(onDisk(entry)),
        lstat: (entry: string) => nativeFs.lstat(onDisk(entry)),
      },
      searchEach,
    );
    const parent = path.join(homeDir, "Developer");
    const child = path.join(parent, "pasta");
    expect(results).toEqual([[child], [child], [parent, child]]);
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
    let reads = 0;
    const picker = homePicker(homeDir);
    const searches = await withFs(
      {
        readdir: (...args: Parameters<typeof nativeFs.readdir>) => {
          reads++;
          return nativeFs.readdir(...args);
        },
      },
      async () => {
        const found = [];
        for (const request of [
          { query: "~/parent/z-target", requestId: "tilde" },
          { cwd: parentDir + "/", query: "z-target", requestId: "absolute" },
        ]) {
          reads = 0;
          await picker.ask({
            limit: 30,
            includeDirectories: true,
            includeFiles: false,
            ...request,
          });
          const reply = picker.replies.pop()!;
          found.push({ reads, entries: reply.entries, error: reply.error });
        }
        return found;
      },
    );
    const [tilde, absolute] = searches;
    expect(tilde.entries).toEqual([{ path: path.join(parentDir, "z-target"), kind: "directory" }]);
    expect(tilde.error).toBeNull();
    expect(tilde.reads).toBeGreaterThan(0);
    expect(tilde.reads).toBeLessThanOrEqual(2);
    expect(absolute.entries).toEqual([{ path: "z-target", kind: "directory" }]);
    expect(absolute.error).toBeNull();
    expect(absolute.reads).toBeGreaterThan(0);
    expect(absolute.reads).toBeLessThanOrEqual(2);
  }, 30_000);
});

// Reading a tree is cheap; re-deriving each entry's path state is not. A scan that asks whether
// every ancestor of every entry is inside the root costs multiples of the read and is what made
// large home directories exceed the client request timeout.
describe("home-tree scan cost", () => {
  const DEPTH = 8;
  const CHAINS = 40;
  let scanRoot: string;
  let searchProcess: Bun.Subprocess | null = null;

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
        searchProcess.kill();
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
  // The searches run in a child with its own 20 s timeout, so the test deadline
  // only has to cover fixture setup.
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
    // A smaller real tree keeps the million-directory repro cheap. Bun has no heap cap like
    // Node's --max-old-space-size, so the searches get the same 128 MB as a budget: their
    // child's peak resident memory over that of a child that only loads the module.
    const moduleUrl = new URL("./directory-suggestions.ts", import.meta.url).href;
    const source = (searches: number) => `
      const { searchDirectoryEntries } = await import(${JSON.stringify(moduleUrl)});
      const results = await Promise.all(Array.from({ length: ${searches} }, (_, index) =>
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
    async function run(searches: number) {
      const child = Bun.spawn([process.execPath, "-e", source(searches)], {
        stdio: ["ignore", "pipe", "inherit"],
        timeout: 20_000,
      });
      searchProcess = child;
      const stdout = await new Response(child.stdout).text();
      await child.exited;
      searchProcess = null;
      const { exitCode: code, signalCode: signal } = child;
      return { code, signal, stdout, maxRSS: child.resourceUsage()!.maxRSS };
    }
    const loaded = await run(0);
    const searched = await run(14);
    expect({ code: searched.code, signal: searched.signal }).toEqual({ code: 0, signal: null });
    expect(JSON.parse(searched.stdout)).toEqual(Array.from({ length: 14 }, () => []));
    expect(searched.maxRSS - loaded.maxRSS).toBeLessThan(128 * 1024 * 1024);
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
    let active = 0;
    let peak = 0;
    let released = false;
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const realpath = async (target: string) => {
      active++;
      peak = Math.max(peak, active);
      try {
        if (!released) await gate;
        return await nativeFs.realpath(target);
      } finally {
        active--;
      }
    };
    return withFs({ realpath }, async () => {
      const searches = Promise.all(
        Array.from({ length: SEARCHES }, (_, index) =>
          searchAbsolute({
            root: path.join(scanRoot, `s${distinctRoots ? index : 0}`),
            query: `nomatch${index}`,
            includeDirectories: true,
            includeFiles: false,
            confidentResultScanThreshold: 5000,
          }),
        ),
      );
      await new Promise((resolve) => setImmediate(resolve));
      const blocked = active;
      released = true;
      release();
      return { blocked, peak, results: await searches };
    }).finally(release);
  }

  it("bounds a stalled search and stops filesystem work after its deadline", async () => {
    const root = scanRoot;
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    let stats = 0;
    let stalls = 0;
    const outcome = await withFs(
      {
        realpath: async (target: string) => {
          if (target !== root) return nativeFs.realpath(target);
          stalls++;
          await gate;
          return root;
        },
        stat: (...args: Parameters<typeof nativeFs.stat>) => {
          if (args[0] === root) stats++;
          return nativeFs.stat(...args);
        },
      },
      async () => {
        const search = searchAbsolute({ root, query: "nomatch", timeoutMs: 20 });
        const completed = await settlesWithin(search, 250);
        release();
        const entries = await search;
        await new Promise((resolve) => setImmediate(resolve));
        return { first: { completed, entries }, stats, stalls };
      },
    ).finally(release);
    expect(outcome).toEqual({ first: { completed: true, entries: [] }, stats: 0, stalls: 1 });
  });

  it("returns results found before its deadline instead of discarding them", async () => {
    const kept = path.join(scanRoot, "kept");
    const stalled = path.join(scanRoot, "a-stalled");
    mkdirSync(kept);
    mkdirSync(stalled);
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    let stalls = 0;
    const readdir = async (...args: Parameters<typeof nativeFs.readdir>) => {
      if (args[0] === stalled) {
        stalls++;
        await gate;
      }
      return nativeFs.readdir(...args);
    };
    const entries = await withFs({ readdir }, () =>
      searchAbsolute({
        root: scanRoot,
        query: "kept",
        includeDirectories: true,
        includeFiles: false,
        timeoutMs: 100,
      }),
    ).finally(release);
    expect(entries).toEqual([{ path: kept, kind: "directory" }]);
    expect(stalls).toBe(1);
  });

  it("timing out one search preserves a shared read for another search", async () => {
    const kept = path.join(scanRoot, "kept");
    mkdirSync(kept);
    const root = scanRoot;
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    let calls = 0;
    const realpath = async (target: string) => {
      if (target !== root) return nativeFs.realpath(target);
      calls++;
      await gate;
      return root;
    };
    const outcome = await withFs({ realpath }, async () => {
      const options = { root, query: "kept" };
      const expires = searchAbsolute({ ...options, timeoutMs: 20 });
      const survives = searchAbsolute(options);
      const expired = await expires;
      release();
      return { expired, entries: await survives, calls };
    }).finally(release);
    expect(outcome).toEqual({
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
    const stuck = new Set([blockedA, blockedB]);
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    let sharedCalls = 0;
    const realpath = async (target: string) => {
      if (stuck.has(target)) {
        await gate;
        return target;
      }
      if (target === shared) sharedCalls++;
      return nativeFs.realpath(target);
    };
    async function searchBoth() {
      // Two stuck reads hold both filesystem slots.
      const holders = [blockedA, blockedB].map((root) => searchAbsolute({ root, query: "none" }));
      await Bun.sleep(50);
      const expires = searchAbsolute({ root: shared, query: "kept", timeoutMs: 20 });
      const survives = searchAbsolute({ root: shared, query: "kept" });
      const expired = await expires;
      release();
      const entries = await survives;
      await Promise.all(holders);
      return { expired, entries, sharedCalls };
    }
    const outcome = await withFs({ realpath }, searchBoth).finally(release);
    expect(outcome).toEqual({
      expired: [],
      entries: [{ path: path.join(shared, "kept"), kind: "directory" }],
      sharedCalls: 1,
    });
  });

  it("frees the slot of a read that never returns, and skips everything under it", async () => {
    const [deadA, deadB, live] = ["a", "b", "c"].map((name) => path.join(scanRoot, name));
    for (const directory of [deadA, deadB, path.join(live, "kept")])
      mkdirSync(directory, { recursive: true });
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const stalled: string[] = [];
    const realpath = async (target: string) => {
      if (!target.startsWith(deadA) && !target.startsWith(deadB)) return nativeFs.realpath(target);
      stalled.push(target);
      await gate;
      return nativeFs.realpath(target);
    };
    const searchPastStalledFolders = async () => {
      const noAnswer = null;
      jest.useFakeTimers();
      // Both slots go to the two stalled folders; the third search waits for one.
      const stuckA = searchAbsolute({ root: deadA, query: "none" });
      const stuckB = searchAbsolute({ root: deadB, query: "none" });
      const survivor = searchAbsolute({ root: live, query: "kept" });
      while (stalled.length < 2) await Promise.resolve();
      jest.advanceTimersByTime(5_000);
      jest.useRealTimers();
      const completed = await settlesWithin(Promise.all([stuckA, stuckB, survivor]), 1_000);
      return {
        completed,
        survivor: completed ? await survivor : noAnswer,
        under: await searchAbsolute({ root: path.join(deadA, "sub"), query: "x", timeoutMs: 500 }),
      };
    };
    const outcome = await withFs({ realpath }, searchPastStalledFolders).finally(release);
    expect(outcome).toEqual({
      completed: true,
      survivor: [{ path: path.join(live, "kept"), kind: "directory" }],
      under: [],
    });
    expect(stalled).toEqual([deadA, deadB]);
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
