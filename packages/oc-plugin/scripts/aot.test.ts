import { expect, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { linkInstalled } from "../test-utils/installed";

const root = join(import.meta.dir, "..");

test("prepare emits runnable validators when the plugin is installed under node_modules", () => {
  const consumer = mkdtempSync(join(tmpdir(), "oi-aot-test-"));
  try {
    const modules = join(consumer, "node_modules");
    const plugin = join(modules, "opencode-improved");
    const files = [
      ...new Bun.Glob("src/**/*.schema.ts").scanSync({ cwd: root }),
      "scripts/aot.ts",
      "package.json",
      "arktype.config.ts",
      "ark.json",
      "tsconfig.json",
      "tsconfig.aot.json",
    ];
    for (const name of files) {
      const target = join(plugin, name);
      mkdirSync(dirname(target), { recursive: true });
      copyFileSync(join(root, name), target);
    }
    linkInstalled(
      modules,
      ["arktype", "@ark/aot", "@types/bun", "@types/node", "cc-proxy", "typescript-6"],
      root,
    );

    const run = (...args: string[]) => {
      const result = Bun.spawnSync([process.execPath, "--no-env-file", ...args], { cwd: plugin });
      if (result.exitCode !== 0) throw new Error(result.stderr.toString());
      return result.stdout.toString();
    };
    run("run", "prepare");
    expect(
      run(
        "-e",
        'import { HiddenProjects } from "#aot/src/projects/projects.schema.js"; console.log(HiddenProjects.allows({ rev: 0, projectIDs: [] }));',
      ),
    ).toBe("true\n");
    expect(run("scripts/aot.ts")).toBe("aot/ is current\n");
  } finally {
    rmSync(consumer, { recursive: true, force: true });
  }
}, 120_000);
