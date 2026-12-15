import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertPrecompiled } from "./precompiled";

test("a program on precompiled validators passes", () => {
  expect(() => assertPrecompiled("This test")).not.toThrow();
});

test("a program Bun runs without ArkType's precompiler fails as it loads", async () => {
  // A directory without bunfig.toml, so Bun loads no preload.
  const cwd = mkdtempSync(join(tmpdir(), "hoorse-uncompiled-"));
  try {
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
    expect(stderr).toContain("precompiledForArktype_3_0_5");
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
