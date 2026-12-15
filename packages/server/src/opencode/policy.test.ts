import { expect, test } from "bun:test";
import { homedir } from "node:os";
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkFolder, type CallPolicy, withholdPrivatePatches } from "./policy.js";
import { OPENCODE_FOLDER_MISSING_MESSAGE } from "@hoorse/protocol/opencode";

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
  const folder = join(root, "folder");
  const alias = join(root, "folder-link");
  try {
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
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("missing folder keeps the compatible bad request wire code", async () => {
  const root = await mkdtemp(join(tmpdir(), "folder-policy-"));
  try {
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
  } finally {
    await rm(root, { recursive: true, force: true });
  }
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
