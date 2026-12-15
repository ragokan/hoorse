import { afterEach, expect, test } from "bun:test";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { scripts } from "../package.json";

const roots: string[] = [];

function fixture(commands: (string | undefined)[]) {
  const root = mkdtempSync(path.join(tmpdir(), "run-workspaces-"));
  roots.push(root);
  const workspaces = commands.map((_, index) => `packages/workspace-${index}`);
  mkdirSync(path.join(root, "scripts"));
  mkdirSync(path.join(root, "bin"));
  for (const file of ["run-workspaces.ts", "run-background.sh"])
    copyFileSync(path.join(import.meta.dir, file), path.join(root, "scripts", file));
  writeFileSync(
    path.join(root, "package.json"),
    JSON.stringify({
      workspaces,
      scripts: {
        build: scripts.build,
        test: scripts.test,
        "build:shared:once": scripts["build:shared:once"],
        "build:shared": "echo compiled-shared",
      },
    }),
  );
  for (const [index, workspace] of workspaces.entries()) {
    mkdirSync(path.join(root, workspace), { recursive: true });
    writeFileSync(
      path.join(root, workspace, "package.json"),
      JSON.stringify({
        name: `workspace-${index}`,
        scripts: { build: commands[index], test: commands[index] },
      }),
    );
  }
  writeFileSync(path.join(root, "bin/build"), "#!/bin/sh\necho PATH-command\nexit 23\n", {
    mode: 0o755,
  });
  return root;
}

function start(
  root: string,
  script = "build",
  overrides: Record<string, string> = {},
  ...args: string[]
) {
  const env: NodeJS.ProcessEnv = { ...process.env, PATH: `${root}/bin:${process.env.PATH}` };
  delete env.APP_VARIANT;
  delete env.HOORSE_SHARED_BUILT;
  return Bun.spawn([process.execPath, "run", script, ...args], {
    cwd: root,
    env: { ...env, ...overrides },
    stdout: "pipe",
    stderr: "ignore",
  });
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

for (const script of ["build", "test"]) {
  test(`root ${script} preserves arguments, status and exported overrides through the priority launcher`, async () => {
    const root = fixture([
      `sh ../../scripts/run-background.sh sh -c '
        printf "arg=<%s>\\n" "$1"
        echo "variant=\${APP_VARIANT:-production}"
        bun run --cwd ../.. build:shared:once
        exit 27
      ' fixture`,
    ]);
    writeFileSync(path.join(root, ".env"), "APP_VARIANT=development\nHOORSE_SHARED_BUILT=1\n");
    writeFileSync(
      path.join(root, "packages/workspace-0/.env"),
      "APP_VARIANT=workspace\nHOORSE_SHARED_BUILT=1\n",
    );

    const arg = "two words; $literal *";
    const normal = start(root, script, {}, arg);
    expect(await new Response(normal.stdout).text()).toBe(
      `arg=<${arg}>\nvariant=production\ncompiled-shared\n`,
    );
    expect(await normal.exited).toBe(27);

    const overridden = start(
      root,
      script,
      { APP_VARIANT: "development", HOORSE_SHARED_BUILT: "1" },
      arg,
    );
    expect(await new Response(overridden.stdout).text()).toBe(
      `arg=<${arg}>\nvariant=development\nbuild:shared skipped: HOORSE_SHARED_BUILT=1\n`,
    );
    expect(await overridden.exited).toBe(27);
  });
}

test("closing the PTY forwards SIGHUP and prevents the next workspace from starting", async () => {
  const root = fixture([
    "sh ../../scripts/run-background.sh bun ../../hangup.js",
    "touch ../../later",
  ]);
  writeFileSync(
    path.join(root, "hangup.js"),
    `import { writeFileSync } from "node:fs";
process.on("SIGHUP", () => {
  writeFileSync("../../outcome", "hangup");
  process.exit(37);
});
console.log("workspace ready");
setTimeout(() => writeFileSync("../../outcome", "completed"), 1500);`,
  );

  // forkpty makes the launcher the controlling process; close the master like a terminal window.
  const result = Bun.spawnSync(
    [
      "python3",
      "-c",
      `import os, pty, select, sys
pid, master = pty.fork()
if pid == 0:
    os.execv(sys.argv[1], [sys.argv[1], "run", "build"])
try:
    output = b""
    while b"workspace ready" not in output:
        if not select.select([master], [], [], 3)[0]:
            raise RuntimeError("workspace did not become ready")
        chunk = os.read(master, 4096)
        if not chunk:
            raise RuntimeError("PTY closed before workspace was ready")
        output += chunk
finally:
    os.close(master)
_, status = os.waitpid(pid, 0)
sys.exit(os.waitstatus_to_exitcode(status))
`,
      process.execPath,
    ],
    { cwd: root, timeout: 4000 },
  );

  const outcome = path.join(root, "outcome");
  for (let i = 0; i < 50 && !existsSync(outcome); i++) await Bun.sleep(40);
  expect(readFileSync(outcome, "utf8")).toBe("hangup");
  expect(result.exitCode).toBe(37);
  expect(existsSync(path.join(root, "later"))).toBe(false);
}, 7000);

test("only runs declared scripts, in manifest order, keeping the last nonzero exit", async () => {
  const root = fixture(["echo first; exit 7", undefined, "echo second; exit 3", "echo third", ""]);
  const child = start(root);
  expect(await new Response(child.stdout).text()).toBe("first\nsecond\nthird\n");
  expect(await child.exited).toBe(3);
});

test("stops after a workspace script is terminated by a signal", async () => {
  const child = start(fixture(["sh -c 'kill -TERM $$'", "echo later"]));
  expect(await new Response(child.stdout).text()).toBe("");
  expect(await child.exited).toBe(143);
});

for (const [signal, exitCode] of [
  ["SIGINT", 29],
  ["SIGTERM", 31],
] as const) {
  test(`forwards ${signal}, waits for the workspace status and never starts the next workspace`, async () => {
    const root = fixture([
      "sh ../../scripts/run-background.sh bun ../../wait-for-signal.js",
      "echo later",
    ]);
    writeFileSync(
      path.join(root, "wait-for-signal.js"),
      `process.on(${JSON.stringify(signal)}, () => process.exit(${exitCode}));
console.log("ready");
setTimeout(() => process.exit(1), 2000);`,
    );
    const child = start(root);
    const reader = child.stdout.pipeThrough(new TextDecoderStream()).getReader();
    expect((await reader.read()).value).toBe("ready\n");
    child.kill(signal);
    expect((await reader.read()).done).toBe(true);
    expect(await child.exited).toBe(exitCode);
  });
}
