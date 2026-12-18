import { expect, mock, test } from "bun:test";
import { homedir, tmpdir } from "node:os";
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { OPENCODE_FOLDER_MISSING_MESSAGE } from "@hoorse/protocol/opencode";
import { removeAfter } from "../../../../test-utils/remove-after.js";

const actualFs = await import("node:fs/promises");
const actualRealpath = actualFs.realpath;
const actualLstat = actualFs.lstat;
const actualStat = actualFs.stat;
let realpathArgs: string[] = [];
mock.module("node:fs/promises", () => ({
  ...actualFs,
  lstat: actualLstat,
  stat: actualStat,
  realpath: async (...args: Parameters<typeof actualRealpath>) => {
    realpathArgs.push(String(args[0]));
    return actualRealpath(...args);
  },
}));
const { checkFolder, prepareCall, withholdPrivatePatches } = await import("./policy.js");
type CallPolicy = import("./policy.js").CallPolicy;

const policy: CallPolicy = { rpcMethods: {}, controlFolder: "/nonexistent", protectedPaths: [] };

// Production and the beta daemon each protect the other's home: its config holds the admission
// hash, and its e2ee key and push tokens are private too.
test.each([".hoorse/config.json", ".hoorse-beta/config.json", ".hoorse-beta/e2ee-key.json"])(
  "withholds the diff patch of a home-private file: %s",
  async (file) => {
    const rows = [{ file, patch: "secret" }];
    await withholdPrivatePatches(policy, homedir(), rows);
    expect(rows[0]?.patch).toBe("");
  },
);

test("withholds old patches when a protected directory is gone under an alias", async () => {
  const root = await mkdtemp(join(tmpdir(), "private-diff-"));
  using _removal = removeAfter(root);
  const folder = join(root, "folder");
  const alias = join(root, "folder-link");
  await mkdir(folder);
  await symlink(folder, alias);
  const rows = [
    { file: "vault/state/hosts.json", patch: "private host diff" },
    { file: "vault/state/config.json", patch: "private config diff" },
    { file: "notes.md", patch: "public diff" },
  ];
  await withholdPrivatePatches(
    { ...policy, protectedPaths: [join(alias, "vault/state")] },
    folder,
    rows,
  );
  expect(rows.map((row) => row.patch)).toEqual(["", "", "public diff"]);
});

test("checks each changed path against one base when the folder is the repo root", async () => {
  const root = await mkdtemp(join(tmpdir(), "private-diff-root-"));
  using _removal = removeAfter(root);
  await mkdir(join(root, ".git"));
  const resolvedRoot = await actualRealpath(root);
  const rows = [
    { file: "public/one.md", patch: "one" },
    { file: "public/two.md", patch: "two" },
    { file: "public/three.md", patch: "three" },
  ];
  realpathArgs = [];
  await withholdPrivatePatches(policy, root, rows);
  expect(rows.map((row) => row.patch)).toEqual(["one", "two", "three"]);
  expect(realpathArgs.filter((arg) => arg.startsWith(resolvedRoot + "/"))).toHaveLength(
    rows.length,
  );
});

test("missing folder keeps the compatible bad request wire code", async () => {
  const root = await mkdtemp(join(tmpdir(), "folder-policy-"));
  using _removal = removeAfter(root);
  expect(await checkFolder(root)).toBe(root);
  await expect(checkFolder(join(root, "missing"))).rejects.toMatchObject({
    code: "bad_request",
    message: OPENCODE_FOLDER_MISSING_MESSAGE,
  });
  await writeFile(join(root, "file"), "");
  await expect(checkFolder(join(root, "file"))).rejects.toMatchObject({
    code: "bad_request",
    message: OPENCODE_FOLDER_MISSING_MESSAGE,
  });
});

test.skipIf(process.getuid?.() === 0)(
  "an unreadable parent is inconclusive, not missing",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "folder-policy-"));
    const parent = join(root, "protected");
    try {
      await mkdir(parent);
      await mkdir(join(parent, "child"));
      await chmod(parent, 0);
      await expect(checkFolder(join(parent, "child"))).rejects.toMatchObject({
        code: "bad_request",
        message: "Folder cannot be read",
      });
    } finally {
      await chmod(parent, 0o700);
      await rm(root, { recursive: true, force: true });
    }
  },
);

// OpenCode owns where a worktree goes (its worktree folder setting), so the app sends no `directory` or `from`.
test("worktree create takes a project, a name and a branch; remove takes a project, a folder and force", async () => {
  const call = (
    method: "POST" | "DELETE",
    body: unknown,
    held = ["session.manage", "files.write"] as const,
  ) =>
    prepareCall(
      policy,
      [...held],
      { type: "opencode.call.request", requestId: "r", method, path: "/api/worktree", body },
      () => {},
    );
  const created = await call("POST", { projectID: "prj_1", name: "feature" });
  expect(created.route.operation).toBe("worktree.create");
  expect(JSON.parse(created.body!)).toEqual({ projectID: "prj_1", name: "feature" });
  expect((await call("POST", { projectID: "prj_1" })).route.operation).toBe("worktree.create");
  for (const body of [
    { projectID: "prj_1", directory: "/tmp" },
    { projectID: "prj_1", from: "/tmp/elsewhere" },
    { name: "feature" },
    [],
  ])
    await expect(call("POST", body)).rejects.toMatchObject({
      code: "bad_request",
      reason: "invalid_worktree_create",
    });
  const removed = await call("DELETE", {
    projectID: "prj_1",
    directory: "/tmp/wt/feature",
    force: false,
  });
  expect(removed.route.operation).toBe("worktree.remove");
  for (const body of [
    { projectID: "prj_1", directory: "/tmp/wt/feature" },
    { projectID: "prj_1", directory: "relative", force: true },
    { projectID: "prj_1", directory: "/tmp/wt/feature", force: true, extra: 1 },
  ])
    await expect(call("DELETE", body)).rejects.toMatchObject({
      code: "bad_request",
      reason: "invalid_worktree_remove",
    });
  // Either permission alone is not enough.
  await expect(
    call("POST", { projectID: "prj_1" }, ["session.manage"] as never),
  ).rejects.toMatchObject({ code: "permission_denied" });
  await expect(
    call("DELETE", { projectID: "prj_1", directory: "/tmp/x", force: false }, [
      "files.write",
    ] as never),
  ).rejects.toMatchObject({ code: "permission_denied" });
});

// Add project's typed `~/path` reaches the daemon as typed: the app can learn the host's home only from
// a directory search, which a loaded host answers empty after its deadline.
test("location.get takes ~ as the host's home, and no other route does", async () => {
  const home = await mkdtemp(join(tmpdir(), "folder-policy-"));
  const previousHome = process.env.HOME;
  process.env.HOME = home;
  const call = (path: string, directory: string) =>
    prepareCall(
      policy,
      ["session.read", "files.read"],
      {
        type: "opencode.call.request",
        requestId: "r",
        method: "GET",
        path,
        query: { "location[directory]": directory },
      },
      () => {},
    );
  try {
    await mkdir(join(home, "code/app"), { recursive: true });
    for (const typed of ["~", "~/", "~/code/app", "~/code/app/"]) {
      const folder = typed.startsWith("~/code") ? join(home, "code/app") : home;
      const prepared = await call("/api/location", typed);
      expect(prepared.folder).toBe(folder);
      expect(new URLSearchParams(prepared.target.split("?")[1]).get("location[directory]")).toBe(
        folder,
      );
    }
    // The expanded folder is checked like any other.
    await expect(call("/api/location", "~/code/missing")).rejects.toMatchObject({
      code: "bad_request",
      message: OPENCODE_FOLDER_MISSING_MESSAGE,
    });
    // Another user's home, and the other routes, still take absolute folders only.
    for (const [path, typed] of [
      ["/api/location", "~other/code/app"],
      ["/api/vcs/status", "~/code/app"],
    ] as const)
      await expect(call(path, typed)).rejects.toMatchObject({
        code: "bad_request",
        reason: "folder_not_normalized",
      });
    expect((await call("/api/vcs/status", join(home, "code/app"))).folder).toBe(
      join(home, "code/app"),
    );
  } finally {
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    await rm(home, { recursive: true, force: true });
  }
});
