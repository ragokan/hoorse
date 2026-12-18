import { expect, test } from "bun:test";
import { markTemporaryProjects } from "./projection";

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
