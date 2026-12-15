import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const serverRoot = path.resolve(import.meta.dir, "../..");
const scratch: string[] = [];

afterEach(() => {
  for (const directory of scratch.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function scratchDirectory(prefix: string): string {
  const directory = mkdtempSync(path.join(tmpdir(), prefix));
  scratch.push(directory);
  return directory;
}

test("each isolated test file's HOORSE_HOME is gone once bun test exits", async () => {
  const probeTmp = scratchDirectory("test-env-tmp-");
  const probeFiles = scratchDirectory("test-env-files-");
  const probeTest = `
    import { existsSync } from "node:fs";
    import { expect, test } from "bun:test";
    test("has a private home", () => {
      expect(existsSync(process.env.HOORSE_HOME!)).toBe(true);
      for (const key of ["XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME"]) {
        expect(process.env[key]?.startsWith(process.env.HOORSE_HOME + "/")).toBe(true);
        expect(existsSync(process.env[key]!)).toBe(true);
      }
      console.log("HOME=" + process.env.HOORSE_HOME);
    });
  `;
  for (const name of ["first.test.ts", "second.test.ts"]) {
    writeFileSync(path.join(probeFiles, name), probeTest);
  }

  // Run with this package's preload, the way the sweep and agents run a file.
  const child = Bun.spawn(
    [
      process.execPath,
      "test",
      "--isolate",
      path.join(probeFiles, "first.test.ts"),
      path.join(probeFiles, "second.test.ts"),
    ],
    {
      cwd: serverRoot,
      env: { ...process.env, TMPDIR: probeTmp },
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  const output = `${stdout}\n${stderr}`;

  expect(code, output).toBe(0);
  const homes = [...output.matchAll(/^HOME=(.+)$/gm)].map((match) => path.dirname(match[1]!));
  expect(homes).toEqual([probeTmp, probeTmp]);
  expect(readdirSync(probeTmp)).toEqual([]);
});
