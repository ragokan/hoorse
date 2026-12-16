import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

// The composed host must keep compiling as cc-proxy's host and the plugin's media modules change,
// and must keep the image budget: a host without it forwards every image as it came. The jit build
// is the one every Bun from 1.4 can make; the ahead-of-time build differs only in compile options.
test("the pool host compiles with the image budget and prints its version", async () => {
  const dir = mkdtempSync(join(process.env.OPENCODE_TEST_HOME ?? "/tmp", "oc-pool-host-"));
  try {
    const outfile = join(dir, "cc-proxy-host");
    const build = Bun.spawn(
      [
        process.execPath,
        "--no-env-file",
        join(import.meta.dir, "pool-host.ts"),
        "--outfile",
        outfile,
        "--mode",
        "jit",
      ],
      { stdout: "pipe", stderr: "pipe" },
    );
    const [out, err] = await Promise.all([
      new Response(build.stdout).text(),
      new Response(build.stderr).text(),
      build.exited,
    ]);
    expect({ code: build.exitCode, err }).toEqual({ code: 0, err: "" });
    expect(out).toContain("(jit)");
    const bytes = Buffer.from(await Bun.file(outfile).arrayBuffer());
    expect(bytes.includes("was sent without the image budget")).toBe(true);
    const version = Bun.spawnSync([outfile, "--version"], {
      env: { PATH: "/usr/bin:/bin" },
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(version.stdout.toString()).toMatch(/^cc-proxy-host \S+ \(hoorse [0-9a-f]{12}\)\n$/);
    expect(version.exitCode).toBe(0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 120_000);
