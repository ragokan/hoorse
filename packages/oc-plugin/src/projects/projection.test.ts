import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ttlMemo } from "../shared/ttl-memo";
import { markTemporaryProjects, projectRows } from "./projection";

async function fixture(run: (root: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "project-rows-"));
  try {
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("a list that remembers does not probe or read worktrees again", async () => {
  await fixture(async (root) => {
    const present = join(root, "present");
    const gone = join(root, "gone");
    await mkdir(present);
    const rows = [
      { id: "present", canonical: present, sandboxes: [] },
      { id: "gone", canonical: gone, sandboxes: [] },
      ...Array.from({ length: 5 }, (_, index) => ({
        id: `gone-git-${index}`,
        canonical: gone,
        sandboxes: [],
        vcs: "git",
      })),
    ];
    let reads = 0;
    const readWorktrees = async () => {
      reads++;
      return [{ directory: gone }];
    };
    const remember = ttlMemo(60_000);
    const first = await projectRows(rows, readWorktrees, undefined, remember);
    expect(first.map((row) => row.id)).toEqual(["present"]);
    expect(reads).toBe(5);
    // Folders that change within the minute are not seen yet: nothing was probed again.
    await mkdir(gone);
    expect(
      (await projectRows(rows, readWorktrees, undefined, remember)).map((row) => row.id),
    ).toEqual(["present"]);
    expect(reads).toBe(5);
    // Without it, every list reads again and sees the folder.
    expect((await projectRows(rows, readWorktrees)).length).toBe(rows.length);
  });
});

test("a list without a memory reads the worktrees of every missing git project each time", async () => {
  await fixture(async (root) => {
    const rows = Array.from({ length: 4 }, (_, index) => ({
      id: `gone-git-${index}`,
      canonical: join(root, "gone"),
      sandboxes: [],
      vcs: "git",
    }));
    let reads = 0;
    const readWorktrees = async () => {
      reads++;
      return [];
    };
    await projectRows(rows, readWorktrees);
    await projectRows(rows, readWorktrees);
    expect(reads).toBe(8);
  });
});

test("throwaway folders are marked temporary, once, and other rows are left alone", async () => {
  const rows: {
    id: string;
    canonical: string;
    name?: string;
    temporary?: boolean;
    sandboxes?: [];
  }[] = [
    { id: "tmp", canonical: "/private/tmp/claude-501/work/scratchpad", sandboxes: [] },
    { id: "folders", canonical: "/private/var/folders/ab/cdef/T/x", name: "kept", sandboxes: [] },
    { id: "marked", canonical: "/tmp/y", temporary: true },
    { id: "app", canonical: "/Users/someone/work/app", sandboxes: [] },
  ];
  const marked = await markTemporaryProjects(rows);
  expect(marked).toEqual([
    { ...rows[0], temporary: true },
    { ...rows[1], temporary: true },
    rows[2],
    rows[3],
  ]);
  expect(marked[2]).toBe(rows[2]);
  expect(marked[3]).toBe(rows[3]);
  expect(rows[0]).not.toHaveProperty("temporary");
  // Nothing to mark: the same array, so a caller can tell nothing changed.
  const kept = [rows[2]!, rows[3]!];
  expect(await markTemporaryProjects(kept)).toBe(kept);
  expect(await markTemporaryProjects(["not a row", null])).toEqual(["not a row", null]);
});
