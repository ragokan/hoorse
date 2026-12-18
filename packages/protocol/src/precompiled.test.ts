import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertPrecompiled } from "./precompiled";
import { removeAfter } from "../../../test-utils/remove-after.js";

test("a program on precompiled validators passes", () => {
  expect(() => assertPrecompiled("This test")).not.toThrow();
});

test("a program Bun runs without ArkType's precompiler fails as it loads", async () => {
  // A directory without bunfig.toml, so Bun loads no preload.
  const cwd = mkdtempSync(join(tmpdir(), "hoorse-uncompiled-"));
  using _removal = removeAfter(cwd);
  const child = Bun.spawn(
    [
      process.execPath,
      "-e",
      `await import(${JSON.stringify(join(import.meta.dir, "precompiled.ts"))})`,
    ],
    { cwd, stdout: "pipe", stderr: "pipe", env: { ...process.env, BUN_OPTIONS: "" } },
  );
  const [code, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
  expect(code).not.toBe(0);
  expect(stderr).toContain("precompiledForArktype_3_0_10");
});
