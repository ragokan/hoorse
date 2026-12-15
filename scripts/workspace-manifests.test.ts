import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import root from "../package.json";

test.each([".", ...root.workspaces])(
  "%s stays private to prevent npm publication",
  async (directory) => {
    const path = join(import.meta.dirname, "..", directory, "package.json");
    const manifest = JSON.parse(await readFile(path, "utf8"));
    expect(manifest).toHaveProperty("private", true);
  },
);
