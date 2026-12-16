import { afterAll, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { signalGroup } from "../test-utils/opencode-process";
import { cacheRoot } from "./cache-root";
import { classify, parseArgs } from "./cached";
import { tryLock } from "./heavy-slots";

const CACHED = join(import.meta.dir, "cached.ts");
const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});
const temp = (name: string) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), `hoorse-${name}-`)));
  roots.push(root);
  return root;
};
const write = (root: string, files: Record<string, string>) => {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
};
const lines = (file: string) =>
  existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : [];
const gitEnv = { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
/** A committed repository; fixture Git keeps away from the user's config and hooks. */
function repo(files: Record<string, string>) {
  const root = temp("wrapped");
  write(root, files);
  for (const args of [
    ["init", "-q"],
    ["add", "-A"],
    ["commit", "-q", "-m", "fixture"],
  ]) {
    const who = ["-c", "user.name=Fixture", "-c", "user.email=f@example.invalid"];
    const result = Bun.spawnSync(["git", ...who, "-c", "core.hooksPath=/dev/null", ...args], {
      cwd: root,
      env: { PATH: process.env.PATH, HOME: process.env.HOME, ...gitEnv },
      stderr: "pipe",
    });
    if (result.exitCode !== 0) throw new Error(result.stderr.toString());
  }
  return root;
}
/** A private cache whose pinned tools are the real cache's, so nothing downloads. */
function cache() {
  const dir = temp("cache");
  const tools = join(cacheRoot(), "tools");
  if (!existsSync(tools))
    throw new Error(`no pinned tools in ${tools}: run bun scripts/ci-local.ts once`);
  symlinkSync(tools, join(dir, "tools"));
  return dir;
}
async function spawn(argv: string[], cwd: string, env: Record<string, string | undefined>) {
  const child = Bun.spawn(argv, { cwd, env, stdout: "pipe", stderr: "pipe" });
  const [code, stdout, stderr] = [
    await child.exited,
    await new Response(child.stdout).text(),
    await new Response(child.stderr).text(),
  ];
  return { code, stdout, stderr };
}
/** An agent's shell, without CI's job variables. */
const shell = (dir: string) => ({
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  TMPDIR: process.env.TMPDIR,
  ...gitEnv,
  HOORSE_CACHE_DIR: dir,
});

describe("build wrappers", () => {
  test("a wrapped build is its script, from the caller's environment with every argument", async () => {
    const counter = join(temp("count"), "runs");
    const ran = () => lines(counter).at(-1);
    // Each script says what it was given and which Node the caller's PATH finds.
    const tool = `name=$1; shift
echo "$name [$*] foo=$FOO preload=$NODE_OPTIONS node=$(command -v node) admitted=$HOORSE_HEAVY_ADMITTED"
echo "$name on stderr" >&2
echo $name >> ${counter}
exit ${"$"}{FAIL:-0}
`;
    const root = repo({
      "tool.sh": tool,
      "package.json": JSON.stringify({
        scripts: {
          "build:shared": `${process.execPath} --no-env-file ${CACHED} build-shared`,
          "build:shared:uncached": "sh tool.sh shared",
        },
      }),
    });
    const env = { ...shell(temp("cache")), FOO: "bar", NODE_OPTIONS: "--no-deprecation" };
    const cases = [
      { cwd: root, command: "build-shared", script: "build:shared:uncached", args: ["--x"] },
    ];
    // With the default slots, and with one.
    for (const slots of [{}, { HOORSE_HEAVY_SLOTS: "1" }])
      for (const failing of [{}, { FAIL: "3" }])
        for (const c of cases) {
          const caller = { ...env, ...slots, ...failing };
          const wrapped = await spawn(
            [process.execPath, CACHED, c.command, ...c.args],
            c.cwd,
            caller,
          );
          expect(ran()).toBe("shared");
          expect(wrapped.stdout).toContain("admitted=1");
          const plain = await spawn([process.execPath, "run", c.script, ...c.args], c.cwd, {
            ...caller,
            HOORSE_HEAVY_ADMITTED: "1",
          });
          // Before the build, the wrapper may wait for memory or a slot and say so on stderr (`heavy: …`, admit()):
          // free memory varies by host, so the compare reads the build's own output.
          const build = { ...wrapped, stderr: wrapped.stderr.replace(/^heavy: .*\n/gm, "") };
          expect(build).toEqual(plain);
        }
  }, 120_000);

  test("admission is advisory: a build runs where vm_stat is missing, as on Linux (review 4)", async () => {
    const counter = join(temp("count"), "runs");
    const root = repo({
      "package.json": JSON.stringify({
        scripts: { "build:shared:uncached": `echo run >> ${counter}` },
      }),
    });
    // Bun, and /bin's sh and ps: no vm_stat.
    const env = { ...shell(temp("cache")), PATH: `${dirname(process.execPath)}:/bin` };
    const result = await spawn([process.execPath, CACHED, "build-shared"], root, env);
    expect(result.code).toBe(0);
    expect(readFileSync(counter, "utf8")).toBe("run\n");
  }, 30_000);

  test("a SIGTERM to the wrapper's PID alone stops its build, whose slot it holds until then (review 4)", async () => {
    const root = repo({
      "package.json": JSON.stringify({ scripts: { "build:shared:uncached": "sleep 30" } }),
    });
    const group = (pgid: number) =>
      Bun.spawnSync(["/bin/ps", "-axo", "pgid=,command="])
        .stdout.toString()
        .split("\n")
        .filter((line) => Number(line.trim().split(/\s+/)[0]) === pgid);
    const sleeping = (pgid: number) => group(pgid).some((line) => line.includes("sleep 30"));
    const dir = temp("cache");
    // Its own group, so the test can see everything it starts.
    const wrapped = Bun.spawn([process.execPath, CACHED, "build-shared"], {
      cwd: root,
      env: shell(dir),
      detached: true,
      stdio: ["ignore", "ignore", "ignore"],
    });
    try {
      for (let i = 0; i < 400 && !sleeping(wrapped.pid); i++) await Bun.sleep(25);
      expect(sleeping(wrapped.pid)).toBe(true);
      const slot = join(dir, "locks/heavy/0.lock");
      expect(tryLock(slot)).toBeUndefined();
      process.kill(wrapped.pid, "SIGTERM");
      const code = await Promise.race([wrapped.exited, Bun.sleep(10_000).then(() => "running")]);
      expect(code).toBe(143);
      for (let i = 0; i < 80 && group(wrapped.pid).length; i++) await Bun.sleep(25);
      expect(group(wrapped.pid)).toEqual([]);
      tryLock(slot)!.release();
    } finally {
      signalGroup(wrapped.pid, "SIGKILL");
    }
  }, 60_000);
});

describe("bun run t", () => {
  test("runs files from CI's job environment with the caller's test variables; a file passes only when a case ran", async () => {
    const counter = join(temp("count"), "runs");
    const record = `appendFileSync(${JSON.stringify(counter)}, \`\${process.env.CI} \${process.env.HOORSE_OPEN_PERF} \${process.env.FOO}\\n\`)`;
    const root = repo({
      "scripts/a.test.ts": `import { test } from "bun:test";
import { appendFileSync } from "node:fs";
test("a", () => ${record});
`,
      "scripts/b.test.ts":
        'import { expect, test } from "bun:test";\ntest("b", () => expect(1).toBe(2));\n',
      "scripts/c.test.ts": 'import { test } from "bun:test";\ntest.skip("c", () => {});\n',
    });
    const env = { ...shell(cache()), HOORSE_OPEN_PERF: "1", FOO: "bar" };
    const t = (...files: string[]) =>
      spawn([process.execPath, CACHED, "test", ...files], root, env);
    const one = await t("scripts/a.test.ts");
    expect(one.code).toBe(0);
    expect(one.stderr).toContain("t: 1 of 1 passed\n");
    expect(lines(counter)).toEqual(["true 1 undefined"]);
    const three = await t("scripts/a.test.ts", "scripts/b.test.ts", "scripts/c.test.ts");
    expect(three.code).toBe(1);
    expect(three.stderr).toContain(
      "t: 1 of 3 passed; failed: scripts/b.test.ts scripts/c.test.ts\n",
    );
    writeFileSync(
      join(root, "files.txt"),
      "scripts/a.test.ts\n\nscripts/b.test.ts\r\nscripts/c.test.ts\n",
    );
    const listed = await t("--files-from", "files.txt");
    expect(listed.code).toBe(1);
    expect(listed.stderr).toContain(
      "t: 1 of 3 passed; failed: scripts/b.test.ts scripts/c.test.ts\n",
    );
  }, 60_000);
});

test("parseArgs splits the files from the runner's arguments", () => {
  expect(parseArgs(["--", "a.test.ts", "b.test.ts", "--", "-t", "x"])).toEqual({
    files: ["a.test.ts", "b.test.ts"],
    runnerArgs: ["-t", "x"],
  });
  expect(parseArgs(["a.test.ts"])).toEqual({ files: ["a.test.ts"], runnerArgs: [] });
});

test("classify names the bun runner for kept packages' test files", () => {
  const runner = (file: string) => {
    const t = classify(file);
    return t && `${t.runner} ${t.cwd || "."}`;
  };
  expect(runner("packages/server/src/x.test.ts")).toBe("bun packages/server");
  expect(runner("packages/cli/tests/12-x.test.ts")).toBe("bun packages/cli");
  expect(runner("scripts/ci-local.test.ts")).toBe("bun .");
  expect(runner("test-utils/opencode.test.ts")).toBe("bun .");
  // The NSH app's tests run under `nsh test`.
  expect(runner("packages/app/src/a.test.tsx")).toBeUndefined();
  expect(runner("packages/desktop/e2e/app.spec.ts")).toBeUndefined();
  expect(runner("packages/server/src/x.ts")).toBeUndefined();
});
