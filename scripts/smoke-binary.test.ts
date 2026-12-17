import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmod, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { version } from "../package.json";

// The compiled binary is the only way to install the daemon and CLI. This builds the host's
// target once with the release build script, into a temporary directory, and runs the checks
// that need a compiled binary on it, so missing embedded assets and broken worker runtimes fail
// before they ship.
const root = path.resolve(import.meta.dirname, "..");
const target = `${process.platform}-${process.arch}`;
let outDir = "";
let binary = "";
// The version build-binaries.ts defines: the root manifest's, or HOORSE_BETA_BINARY_VERSION when set.
// The binary must print exactly this, not just some x.y.z.
const expectedVersion = process.env.HOORSE_BETA_BINARY_VERSION ?? version;
// Extra build-binaries.ts flags (e.g. --aot --trim), so the same smoke runs on the AOT target.
const buildFlags = (process.env.HOORSE_BINARY_BUILD_FLAGS ?? "").split(/\s+/).filter(Boolean);

async function run(command: string[], options: { cwd?: string; env?: NodeJS.ProcessEnv } = {}) {
  const child = Bun.spawn(command, {
    cwd: options.cwd ?? root,
    env: options.env ?? process.env,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { stdout, stderr, code };
}

beforeAll(async () => {
  outDir = await mkdtemp(path.join(tmpdir(), "hoorse-binary-smoke-"));
  binary = path.join(outDir, `hoorse-${target}`);
  const build = await run(
    [process.execPath, "scripts/build-binaries.ts", target, "--ad-hoc", ...buildFlags],
    {
      env: { ...process.env, HOORSE_BINARY_OUT_DIR: outDir },
    },
  );
  expect(build.code, build.stderr).toBe(0);
}, 300_000);

afterAll(async () => {
  if (outDir) await rm(outDir, { recursive: true, force: true });
});

test("the release build targets Apple silicon only", async () => {
  const build = await run(
    [process.execPath, "scripts/build-binaries.ts", "darwin-x64", "--ad-hoc", ...buildFlags],
    { env: { ...process.env, HOORSE_BINARY_OUT_DIR: outDir } },
  );
  expect(build.code).not.toBe(0);
  expect(build.stderr).toContain("Unsupported target: darwin-x64");
});

test("the compiled manager output role captures timestamped private metadata without raw output", async () => {
  const home = await mkdtemp(path.join(outDir, "manager-output-"));
  try {
    const child = spawn(binary, ["--hoorse-role=manager-output", home], {
      env: { PATH: process.env.PATH },
      stdio: ["pipe", "ignore", "pipe"],
    });
    const exited = once(child, "exit");
    child.stdin!.end(
      "[DaemonRunner] Starting fixture\n\nError: opaque-manager-secret\n\nUNRECOGNIZED_SETTING=opaque-environment-secret\n\n",
    );
    expect((await exited)[0]).toBe(0);
    const file = path.join(home, "manager-logs/output.log");
    const text = await readFile(file, "utf8");
    expect(text).toContain('"kind":"lifecycle"');
    expect(text).toContain('"kind":"exception"');
    expect(text).not.toContain("opaque-manager-secret");
    expect(text).not.toContain("opaque-environment-secret");
    expect(JSON.parse(text.split("\n")[0]!).time).toBeGreaterThan(0);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect((await stat(path.dirname(file))).mode & 0o777).toBe(0o700);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}, 30000);

test(`the compiled ${target} binary passes the release smoke`, async () => {
  const smoke = await run([process.execPath, "scripts/smoke-binary.ts", binary], {
    env: {
      ...process.env,
      TMPDIR: outDir,
      HOORSE_CLI: path.join(outDir, "unrelated-caller-cli"),
    },
  });
  expect((await readdir(outDir)).sort()).toEqual([
    `claude-launcher-${target}`,
    `hoorse-${target}`,
    `mcp-supervise-${target}`,
  ]);
  expect(smoke.code, `${smoke.stderr}\n${smoke.stdout}`).toBe(0);
  expect(smoke.stdout).toContain(`PASS ${target}: `);
}, 300_000);

// The plugin runs this program as the Claude launcher of every Claude launch (launcher-binary.ts):
// launcher.test.ts, which tests the source, runs against the binary this build wrote.
test("the compiled Claude launcher passes the launcher's own tests", async () => {
  const tests = await run(
    [process.execPath, "--no-env-file", "scripts/test.ts", "src/accounts/claude/launcher.test.ts"],
    {
      cwd: path.join(root, "packages/oc-plugin"),
      env: {
        ...process.env,
        HOORSE_CLAUDE_LAUNCHER_UNDER_TEST: path.join(outDir, `claude-launcher-${target}`),
      },
    },
  );
  expect(tests.code, `${tests.stdout}\n${tests.stderr}`).toBe(0);
}, 120_000);

test("the compiled manager-output role supports the daemon service's private collector contract", async () => {
  const home = await mkdtemp(path.join(outDir, "manager-output-"));
  const role = "--hoorse-role=manager-output";
  const env = { HOME: outDir, PATH: "/usr/bin:/bin" };
  try {
    const child = Bun.spawn([binary, role, home], {
      env,
      stdin: "pipe",
      stdout: "ignore",
      stderr: "pipe",
    });
    child.stdin.write("Listening on compiled fixture sentinel\n");
    child.stdin.end();
    const error = await new Response(child.stderr).text();
    expect(await child.exited).toBe(0);
    expect(error).toBe("");
    const directory = path.join(home, "manager-logs");
    const file = path.join(directory, "output.log");
    const text = await readFile(file, "utf8");
    expect(text).toContain('"kind":"listening"');
    expect(text).not.toContain("compiled fixture sentinel");
    expect(JSON.parse(text.trim()).time).toBeNumber();
    expect((await stat(directory)).mode & 0o777).toBe(0o700);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    // This is the deployment preflight's non-writing EOF probe, not an installed service action.
    const unavailable = Bun.spawn([binary, role, "/dev/null"], {
      env,
      stdin: "ignore",
      stdout: "ignore",
      stderr: "pipe",
    });
    expect(await unavailable.exited).toBe(0);
    expect(await new Response(unavailable.stderr).text()).toBe("");
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}, 60_000);

// A compiled executable reads the bunfig.toml of the directory it starts in unless built not to
// (compiled-executable.ts, whose test covers .env too). Hoorse started in another repo, or in
// packages/server, would run that repo's preload; this one throws.
test("the compiled binary starts beside a bunfig whose preload throws", async () => {
  const directory = await mkdtemp(path.join(outDir, "foreign-checkout-"));
  try {
    await writeFile(path.join(directory, "bunfig.toml"), 'preload = ["./preload.ts"]\n');
    await writeFile(
      path.join(directory, "preload.ts"),
      'throw new Error("a bunfig preload ran");\n',
    );
    const started = await run([binary, "--version"], {
      cwd: directory,
      env: { PATH: "/usr/bin:/bin", HOME: directory },
    });
    expect({ ...started, stdout: started.stdout.trim() }).toEqual({
      code: 0,
      stdout: expectedVersion,
      stderr: "",
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 60_000);
// A binary built without the flag still starts and passes every other smoke check, so the smoke
// looks for a refused --preload file. Two tiny executables show it tells the builds apart.
test("the smoke tells a binary with strict code generation from one without it", async () => {
  const { assertRefusesCodeGeneration } = await import("./smoke-binary");
  const directory = await mkdtemp(path.join(outDir, "strict-flag-"));
  try {
    const entry = path.join(directory, "hello.ts");
    await Bun.write(entry, 'console.log("hello");\n');
    const compile = async (name: string, flags: string[]) => {
      const outfile = path.join(directory, name);
      const build = await run([
        process.execPath,
        "build",
        "--compile",
        ...flags,
        `--outfile=${outfile}`,
        entry,
      ]);
      expect(build.code, build.stderr).toBe(0);
      return outfile;
    };
    const strict = await compile("strict", [
      "--compile-exec-argv=--disallow-code-generation-from-strings=strict",
    ]);
    const lax = await compile("lax", []);
    const env = { PATH: "/usr/bin:/bin" };
    await assertRefusesCodeGeneration(strict, directory, env);
    await expect(assertRefusesCodeGeneration(lax, directory, env)).rejects.toThrow(
      /ran a --preload file/,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 60_000);

test("a failed daemon cleanup still removes the smoke's temporary home", async () => {
  const { cleanupSmokeRoot } = await import("./smoke-binary");
  const smokeHome = await mkdtemp(path.join(outDir, "cleanup-failure-"));
  const failure = new Error("stopping the test daemon failed");
  try {
    await expect(
      cleanupSmokeRoot(smokeHome, async () => {
        throw failure;
      }),
    ).rejects.toBe(failure);
    await expect(readdir(smokeHome)).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    await rm(smokeHome, { recursive: true, force: true });
  }
});

test("a failed smoke preserves its CLI error when no daemon log exists", async () => {
  const fake = path.join(outDir, "failing-cli");
  await Bun.write(fake, `#!/bin/sh\nprintf 'fixture CLI failure\\n' >&2\nexit 7\n`);
  await chmod(fake, 0o700);
  try {
    const smoke = await run([process.execPath, "scripts/smoke-binary.ts", fake], {
      env: { ...process.env, TMPDIR: outDir },
    });
    expect(smoke.code).not.toBe(0);
    expect(smoke.stderr).toContain("fixture CLI failure");
    expect(smoke.stderr).not.toContain("ReferenceError");
  } finally {
    await rm(fake, { force: true });
  }
});

test("the compiled smoke owns its child environment even when its caller has provider and runtime overrides", async () => {
  const directory = await mkdtemp(path.join(outDir, "environment-boundary-"));
  try {
    const capture = path.join(directory, "child-env.json");
    const fake = path.join(directory, "compiled-cli");
    const poisoned = path.join(directory, "caller-preload.js");
    const leaked = path.join(directory, "caller-preload-ran");
    const seeder = path.join(directory, "seed-env.js");
    const markers = {
      ANTHROPIC_API_KEY: "fixture-not-a-credential",
      OPENAI_API_KEY: "fixture-not-a-credential",
      CLAUDE_CONFIG_DIR: path.join(directory, "caller-claude"),
      OPENCODE_CONFIG: path.join(directory, "caller-opencode.json"),
      OPENCODE_SERVER_PASSWORD: "fixture-not-a-password",
      BUN_OPTIONS: `--preload=${poisoned}`,
      HOORSE_CLI: path.join(directory, "caller-cli"),
      PORT: "3737",
    };
    await writeFile(
      fake,
      `#!${process.execPath}\nawait Bun.write(${JSON.stringify(capture)}, JSON.stringify(process.env)); process.exit(73);\n`,
      { mode: 0o755 },
    );
    await writeFile(
      poisoned,
      `require("node:fs").writeFileSync(${JSON.stringify(leaked)}, "ran");\n`,
    );
    // Seed after Bun parses its own flags so only the smoke's child can observe the override.
    await writeFile(seeder, `Object.assign(process.env, ${JSON.stringify(markers)});\n`);
    const result = await run([
      process.execPath,
      "--preload",
      seeder,
      "scripts/smoke-binary.ts",
      fake,
    ]);
    expect(result.code).not.toBe(0);
    const captured = JSON.parse(await readFile(capture, "utf8"));
    for (const key of Object.keys(markers)) expect(captured).not.toHaveProperty(key);
    expect(captured.PATH).toBe("/usr/bin:/bin");
    expect(captured.HOME).not.toBe(process.env.HOME);
    expect(captured.HOORSE_HOME).toContain("hoorse-compiled-smoke-");
    expect(await Bun.file(leaked).exists()).toBe(false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
