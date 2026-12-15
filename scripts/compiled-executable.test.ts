import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { COMPILED_EXECUTABLE_AUTOLOAD } from "./compiled-executable";

const dir = mkdtempSync(join(tmpdir(), "compiled-executable-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

writeFileSync(join(dir, "bunfig.toml"), 'preload = ["./marker.ts"]\n');
writeFileSync(
  join(dir, "marker.ts"),
  "(globalThis as Record<string, unknown>).bunfigRan = true;\n",
);
writeFileSync(join(dir, ".env"), "HOORSE_PROBE_DOTENV=loaded\n");
writeFileSync(
  join(dir, "entry.ts"),
  "const g = globalThis as Record<string, unknown>;\n" +
    "console.log(JSON.stringify({ bunfig: g.bunfigRan === true, dotenv: process.env.HOORSE_PROBE_DOTENV ?? null }));\n",
);

async function startIn(cwd: string, compile: Record<string, unknown>) {
  const outfile = join(dir, `probe-${Object.keys(compile).length}`);
  const build = await Bun.build({
    entrypoints: [join(dir, "entry.ts")],
    compile: { outfile, ...compile },
  });
  expect(build.success).toBe(true);
  const env = { ...process.env };
  delete env.HOORSE_PROBE_DOTENV;
  const run = Bun.spawnSync([outfile], { cwd, env, stderr: "pipe" });
  expect(run.stderr.toString()).toBe("");
  return JSON.parse(run.stdout.toString());
}

test("Hoorse's binaries read no bunfig.toml or .env from the directory they start in", async () => {
  // Bun's defaults read both, so the probe would see them.
  expect(await startIn(dir, {})).toEqual({ bunfig: true, dotenv: "loaded" });
  expect(await startIn(dir, COMPILED_EXECUTABLE_AUTOLOAD)).toEqual({ bunfig: false, dotenv: null });
});
