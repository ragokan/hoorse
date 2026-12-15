import { expect, test } from "bun:test";
import { copyFileSync, mkdirSync, realpathSync, renameSync, symlinkSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { createOwnedTemp, removeOwnedTemp } from "../scripts/ci-owned-temp";

test("cleanup accepts only owned paths and rejects protected and escaping paths", () => {
  const root = createOwnedTemp({ prefix: "opencode-owned-temp-test-" });
  const removed: string[] = [];
  const fake = (path: string) => removed.push(path);
  try {
    const child = createOwnedTemp({ parent: root.path, prefix: "child-" });
    removeOwnedTemp(root, { remove: fake });
    removeOwnedTemp(child, { remove: fake });
    expect(removed).toEqual([root.path, child.path]);
    removed.length = 0;

    const lookalike = join(root.path, "opencode-owned-temp-lookalike");
    mkdirSync(lookalike);
    for (const path of [
      "/",
      "/tmp",
      realpathSync("/tmp"),
      tmpdir(),
      process.env.TMPDIR,
      homedir(),
      process.env.HOME,
    ].filter((value): value is string => Boolean(value))) {
      expect(() => removeOwnedTemp({ path, owner: root.owner }, { remove: fake })).toThrow();
    }
    expect(() =>
      removeOwnedTemp({ path: lookalike, owner: root.owner }, { remove: fake }),
    ).toThrow();
    expect(() => removeOwnedTemp(root, { run: "another-run", remove: fake })).toThrow();
    expect(() => removeOwnedTemp({ ...root, owner: "another-owner" }, { remove: fake })).toThrow();
    expect(() =>
      removeOwnedTemp({ ...root, path: join(root.path, "..") }, { remove: fake }),
    ).toThrow();
    expect(() =>
      removeOwnedTemp({ ...root, path: join(root.path, "..", "escape") }, { remove: fake }),
    ).toThrow();
    expect(() => removeOwnedTemp({ ...root, path: "/tmp" }, { remove: fake })).toThrow();
    expect(removed).toEqual([]);
  } finally {
    removeOwnedTemp(root);
  }
});

test("cleanup rejects symlink targets and parents without calling the remover", () => {
  const root = createOwnedTemp({ prefix: "opencode-owned-symlink-test-" });
  const removed: string[] = [];
  const fake = (path: string) => removed.push(path);
  try {
    mkdirSync(join(root.path, "actual"));
    mkdirSync(join(root.path, "actual", "child"));
    symlinkSync("actual", join(root.path, "link"), "dir");
    expect(() =>
      removeOwnedTemp({ ...root, path: join(root.path, "link") }, { remove: fake }),
    ).toThrow();
    expect(() =>
      removeOwnedTemp(
        { path: join(root.path, "link", "child"), owner: root.owner },
        { remove: fake },
      ),
    ).toThrow();
    expect(removed).toEqual([]);
  } finally {
    removeOwnedTemp(root);
  }
});

test("cleanup rejects a replaced minted directory even with its copied receipt", () => {
  const root = createOwnedTemp({ prefix: "opencode-owned-replacement-test-" });
  const removed: string[] = [];
  try {
    const child = createOwnedTemp({ parent: root.path, prefix: "child-" });
    const original = `${child.path}-original`;
    renameSync(child.path, original);
    mkdirSync(child.path);
    copyFileSync(
      join(original, ".hoorse-temp-owner.json"),
      join(child.path, ".hoorse-temp-owner.json"),
    );
    expect(() => removeOwnedTemp(child, { remove: (path) => removed.push(path) })).toThrow();
    expect(removed).toEqual([]);
  } finally {
    removeOwnedTemp(root);
  }
});
