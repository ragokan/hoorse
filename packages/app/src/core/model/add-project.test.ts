// The Add project flow's data rules.
import { describe, expect, test } from "nsh/test";
import {
  buildAddProjectMethods,
  buildProjectPickerOptions,
  expandHomePath,
  typedFolderPath,
  buildWorkingDirectorySuggestions,
  describeDirectory,
  directoryNameError,
  filterAddProjectHosts,
  folderSearch,
  homeFromTildeSearch,
  isOpenableProjectPath,
  joinDirectoryPath,
  shortenPath,
} from "./add-project";

describe("buildWorkingDirectorySuggestions", () => {
  const cases: [string, string[], string[], string, string[]][] = [
    ["returns de-duplicated recommendations when query is empty", ["/Users/me/projects/hoorse", "/Users/me/projects/hoorse"], ["/Users/me/projects/playground"], "", ["/Users/me/projects/hoorse"]],
    [
      "keeps fuzzy recommendation matches before de-duplicated daemon suggestions",
      ["/Users/me/projects/hoorse-desktop", "/Users/me/documents"],
      ["/Users/me/projects/hoorse-plan", "/Users/me/projects/hoorse-desktop"],
      "pso",
      ["/Users/me/projects/hoorse-desktop", "/Users/me/projects/hoorse-plan"],
    ],
    ["does not reinterpret daemon-ranked suggestions", [], ["/Users/me/projects/hoorse-desktop"], "a-query-ranked-by-the-daemon", ["/Users/me/projects/hoorse-desktop"]],
    [
      "matches recommended paths using the complete path text",
      ["/Users/me/archive/projects/hoorse-desktop", "/Users/me/projects/hoorse-desktop"],
      [],
      "projects/hrs",
      ["/Users/me/archive/projects/hoorse-desktop", "/Users/me/projects/hoorse-desktop"],
    ],
    ["fuzzy-matches recommended paths using their full path", ["/Users/me/projects/blankpage/editor"], [], "blank page editor", ["/Users/me/projects/blankpage/editor"]],
    [
      "treats '~' as an active query and includes daemon suggestions",
      ["/Users/me/projects/hoorse"],
      ["/Users/me/documents", "/Users/me/projects"],
      "~",
      ["/Users/me/projects/hoorse", "/Users/me/documents", "/Users/me/projects"],
    ],
  ];
  for (const [name, recommendedPaths, serverPaths, query, expected] of cases)
    test(name, () => expect(buildWorkingDirectorySuggestions({ recommendedPaths, serverPaths, query })).toEqual(expected));
});

describe("project picker options", () => {
  test("accepts POSIX and tilde paths", () => {
    expect(isOpenableProjectPath("/repo")).toBe(true);
    expect(isOpenableProjectPath("~/src")).toBe(true);
  });

  test("rejects relative input", () => {
    for (const query of ["repo", "repo/sub", "c:repo", ""]) expect(isOpenableProjectPath(query)).toBe(false);
  });

  test("does not create an open-path row for word queries", () => {
    expect(buildProjectPickerOptions({ recommendedPaths: ["/repo/api"], serverPaths: ["/repo/app"], query: "repo" })).toEqual([
      { kind: "suggestion", path: "/repo/api" },
      { kind: "suggestion", path: "/repo/app" },
    ]);
  });

  test("puts an absolute path row first", () => {
    expect(buildProjectPickerOptions({ recommendedPaths: ["/repo/api"], serverPaths: ["/repo/api"], query: "/repo" })).toEqual([
      { kind: "path", path: "/repo" },
      { kind: "suggestion", path: "/repo/api" },
    ]);
  });

  test("puts a home-relative path row first", () => {
    expect(
      buildProjectPickerOptions({ recommendedPaths: ["/Users/mo/src/api"], serverPaths: ["/Users/mo/src/api"], query: "~/src" }),
    ).toEqual([
      { kind: "path", path: "~/src" },
      { kind: "suggestion", path: "/Users/mo/src/api" },
    ]);
  });

  // The daemon refuses a "~" spelling outright, so a typed home-relative path expands against
  // the HOST's home folder before it is offered (and sent).
  test("expands a typed home-relative path against the host home folder", () => {
    expect(
      buildProjectPickerOptions({
        recommendedPaths: [],
        serverPaths: [],
        query: "~/coding/sample-app/",
        homeDir: "/Users/dev",
      }),
    ).toEqual([{ kind: "path", path: "/Users/dev/coding/sample-app" }]);
  });

  test("does not duplicate a suggestion the expanded typed path already names", () => {
    expect(
      buildProjectPickerOptions({
        recommendedPaths: ["/Users/mo/src"],
        serverPaths: [],
        query: "~/src",
        homeDir: "/Users/mo",
      }),
    ).toEqual([{ kind: "suggestion", path: "/Users/mo/src" }]);
  });

  test("expandHomePath expands ~ and ~/ against the host home, and stands otherwise", () => {
    expect(expandHomePath("~", "/Users/mo")).toBe("/Users/mo");
    expect(expandHomePath("~/", "/Users/mo")).toBe("/Users/mo");
    expect(expandHomePath("~/coding/sample-app/", "/Users/mo")).toBe("/Users/mo/coding/sample-app");
    expect(expandHomePath("/repo/app/", "/Users/mo")).toBe("/repo/app");
    expect(expandHomePath("~/src", undefined)).toBe("~/src");
  });

  // The daemon lists its home folder's own children as absolute paths for a `~` search and nothing
  // for a blank query (the home search is explicit), so the home is the rows' shared parent.
  test("homeFromTildeSearch reads the host home off the rows of a ~ search", () => {
    expect(homeFromTildeSearch(["/Users/mo/coding", "/Users/mo/notes"])).toBe("/Users/mo");
    expect(homeFromTildeSearch(["/home/mo/coding"])).toBe("/home/mo");
    expect(homeFromTildeSearch(["/root/src"])).toBe("/root");
    expect(homeFromTildeSearch(["/src"])).toBe("/");
  });

  test("homeFromTildeSearch makes no claim without rows or when they disagree", () => {
    expect(homeFromTildeSearch([])).toBeUndefined();
    expect(homeFromTildeSearch(["/Users/mo/coding", "/Users/other/notes"])).toBeUndefined();
    expect(homeFromTildeSearch(["coding", "notes"])).toBeUndefined();
  });

  test("does not duplicate an existing suggestion", () => {
    expect(buildProjectPickerOptions({ recommendedPaths: ["/repo/api"], serverPaths: ["/repo/app"], query: "/repo/app" })).toEqual([
      { kind: "suggestion", path: "/repo/app" },
    ]);
  });

  // The daemon refuses a folder spelled with a trailing slash.
  test("a typed folder that ends in a slash is the folder itself", () => {
    expect(buildProjectPickerOptions({ recommendedPaths: [], serverPaths: [], query: "/repo/new/" })).toEqual([
      { kind: "path", path: "/repo/new" },
    ]);
    expect(buildProjectPickerOptions({ recommendedPaths: [], serverPaths: ["/repo/app"], query: "/repo/app//" })).toEqual([
      { kind: "suggestion", path: "/repo/app" },
    ]);
    expect([typedFolderPath("/"), typedFolderPath("//"), typedFolderPath("~/src/")]).toEqual(["/", "/", "~/src"]);
  });
});

describe("folderSearch", () => {
  test("scopes absolute completion to its explicit parent and resolves relative suggestions", () => {
    const posix = folderSearch("/mnt/repos/proj");
    expect(posix.input).toEqual({ cwd: "/mnt/repos/", query: "proj" });
    expect(posix.resolve("project")).toBe("/mnt/repos/project");
    expect(folderSearch("/pro").input).toEqual({ cwd: "/", query: "pro" });
    const windows = folderSearch("C:\\repos\\proj");
    expect(windows.input).toEqual({ cwd: "C:\\repos\\", query: "proj" });
    expect(windows.resolve("project")).toBe("C:\\repos\\project");
    const home = folderSearch("~/proj");
    expect(home.input).toEqual({ query: "~/proj" });
    expect(home.resolve("/home/user/project")).toBe("/home/user/project");
  });
});

describe("methods, hosts and names", () => {
  const host = { hostId: "local", label: "studio", canBrowse: false };

  test("offers search and New directory, no Clone; Browse only where a folder dialog exists", () => {
    expect(buildAddProjectMethods(host).map((method) => method.id)).toEqual(["directory-search", "new-directory"]);
    expect(buildAddProjectMethods({ ...host, canBrowse: true })).toEqual([
      { id: "directory-search", label: "Search for directory", description: "Find a directory on studio" },
      { id: "browse", label: "Browse", description: "Choose or create a directory in Finder" },
      { id: "new-directory", label: "New directory", description: "Create an empty directory on studio" },
    ]);
  });

  test("filters hosts by label or id", () => {
    const hosts = [host, { hostId: "buildbox", label: "Build box", canBrowse: false }];
    expect(filterAddProjectHosts(hosts, "build").map((entry) => entry.hostId)).toEqual(["buildbox"]);
    expect(filterAddProjectHosts(hosts, "LOCAL").map((entry) => entry.hostId)).toEqual(["local"]);
    expect(filterAddProjectHosts(hosts, " ")).toHaveLength(2);
  });

  test("names directories by their own name with the parent as context", () => {
    expect(shortenPath("/Users/mo/code/acme-web")).toBe("~/code/acme-web");
    expect(describeDirectory("/Users/mo/code/acme-web/")).toEqual({ name: "acme-web", parent: "~/code" });
    expect(describeDirectory("/")).toEqual({ name: "/", parent: null });
    expect(joinDirectoryPath("/Users/mo/code/", "new")).toBe("/Users/mo/code/new");
    expect(joinDirectoryPath("C:\\code", "new")).toBe("C:\\code\\new");
  });

  test("New directory refuses empty, dot and slashed names", () => {
    for (const name of ["", "  ", ".", "..", "a/b", "a\\b"]) expect(directoryNameError(name)).toBe("Enter a directory name");
    expect(directoryNameError(" fresh ")).toBe(null);
  });
});