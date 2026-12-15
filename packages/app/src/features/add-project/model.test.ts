// The Add project page stack and picker option rules.
//   nsh test src/features/add-project/model.test.ts
import { describe, expect, test } from "nsh/test";
import {
  applyAvailableAddProjectHosts,
  backAddProjectPage,
  chooseAddProjectHost,
  currentAddProjectPage,
  moveAddProjectActiveIndex,
  moveAddProjectSelection,
  openAddProjectFlow,
  openDirectorySearchPage,
  openNewDirectoryNamePage,
  openNewDirectoryParentPage,
  setAddProjectActiveIndex,
  setAddProjectPageInput,
  setNewDirectoryName,
  type AddProjectHost,
} from "./model";
import { buildProjectPickerOptions, describeDirectory, joinDirectoryPath, typedFolderPath } from "../../core";

const HOST: AddProjectHost = {
  serverId: "host-1",
  label: "Local",
  canBrowse: true,
};

describe("Add Project navigation", () => {
  test("skips a single connected host without adding it to history", () => {
    const state = openAddProjectFlow({ hosts: [HOST] });

    expect(currentAddProjectPage(state)).toEqual({
      kind: "method",
      hostId: "host-1",
      activeIndex: 0,
      error: null,
      isSubmitting: false,
    });
    expect(backAddProjectPage(state)).toBeNull();
  });

  test("restores page input and selection after Back", () => {
    const secondHost = { ...HOST, serverId: "host-2", label: "Remote" };
    let state = openAddProjectFlow({ hosts: [HOST, secondHost] });
    state = setAddProjectPageInput(state, "rem");
    state = setAddProjectActiveIndex(state, 1);
    state = chooseAddProjectHost(state, secondHost.serverId);
    state = openDirectorySearchPage(state, secondHost.serverId);

    state = backAddProjectPage(state) ?? state;
    state = backAddProjectPage(state) ?? state;

    expect(currentAddProjectPage(state)).toEqual({
      kind: "host",
      query: "rem",
      activeIndex: 1,
      error: null,
    });
  });

  test("wraps keyboard selection in both directions", () => {
    expect(moveAddProjectActiveIndex(2, 3, "next")).toBe(0);
    expect(moveAddProjectActiveIndex(0, 3, "previous")).toBe(2);
    expect(moveAddProjectSelection(0, [true, false, true], "next")).toBe(2);
  });

  test("restores a directory name after returning to and reselecting its parent", () => {
    let state = openAddProjectFlow({ hosts: [HOST] });
    state = openNewDirectoryParentPage(state, HOST.serverId);
    state = openNewDirectoryNamePage(state, HOST.serverId, "~/dev");
    state = setNewDirectoryName(state, "command-center");
    state = backAddProjectPage(state) ?? state;
    state = openNewDirectoryNamePage(state, HOST.serverId, "~/dev");

    expect(currentAddProjectPage(state)).toMatchObject({
      kind: "new-directory-name",
      parentPath: "~/dev",
      name: "command-center",
    });
  });

  // Port additions: the flow's own uses of the model.
  test("starts on the preferred host, else on the host page", () => {
    const remote = { ...HOST, serverId: "host-2", label: "Remote" };
    expect(currentAddProjectPage(openAddProjectFlow({ hosts: [HOST, remote], preferredHostId: "host-2" }))).toMatchObject({
      kind: "method",
      hostId: "host-2",
    });
    expect(currentAddProjectPage(openAddProjectFlow({ hosts: [HOST, remote] })).kind).toBe("host");
    expect(currentAddProjectPage(openAddProjectFlow({ hosts: [] })).kind).toBe("host");
  });

  test("moves past the host page when the only host connects later", () => {
    const empty = openAddProjectFlow({ hosts: [] });
    const updated = applyAvailableAddProjectHosts(empty, [HOST]);
    expect(currentAddProjectPage(updated)).toMatchObject({ kind: "method", hostId: "host-1" });
    // Once past the host page, a host change only updates the list.
    const later = applyAvailableAddProjectHosts(updated, []);
    expect(currentAddProjectPage(later)).toMatchObject({ kind: "method", hostId: "host-1" });
    expect(later.hosts).toEqual([]);
  });
});

describe("buildProjectPickerOptions (trailing slash & path spelling)", () => {
  test("opens a typed folder with a trailing slash as the folder itself", () => {
    expect(
      buildProjectPickerOptions({
        recommendedPaths: [],
        serverPaths: ["/repo/app/api"],
        query: "/repo/app/",
      }),
    ).toEqual([
      { kind: "path", path: "/repo/app" },
      { kind: "suggestion", path: "/repo/app/api" },
    ]);
    expect(
      buildProjectPickerOptions({ recommendedPaths: [], serverPaths: [], query: " /repo/app// " }),
    ).toEqual([{ kind: "path", path: "/repo/app" }]);
    expect(
      buildProjectPickerOptions({ recommendedPaths: [], serverPaths: [], query: "/" }),
    ).toEqual([{ kind: "path", path: "/" }]);
    expect(
      buildProjectPickerOptions({ recommendedPaths: [], serverPaths: [], query: "///" }),
    ).toEqual([{ kind: "path", path: "/" }]);
  });

  test("offers a suggested folder once when its typed path ends in a slash", () => {
    expect(
      buildProjectPickerOptions({
        recommendedPaths: [],
        serverPaths: ["/repo/app"],
        query: "/repo/app/",
      }),
    ).toEqual([{ kind: "suggestion", path: "/repo/app" }]);
  });

  test("keeps typed casing and path spelling verbatim", () => {
    expect(typedFolderPath("~/Code/MyApp/")).toBe("~/Code/MyApp");
    expect(
      buildProjectPickerOptions({ recommendedPaths: [], serverPaths: [], query: "/Users/Demo/Symlink/" }),
    ).toEqual([{ kind: "path", path: "/Users/Demo/Symlink" }]);
  });
});

describe("describeDirectory & joinDirectoryPath", () => {
  test("splits folder name and parent, and joins without duplicating slashes", () => {
    expect(describeDirectory("/Users/demo/code/aurora")).toEqual({ name: "aurora", parent: "~/code" });
    expect(joinDirectoryPath("~/dev/", "new")).toBe("~/dev/new");
  });
});
