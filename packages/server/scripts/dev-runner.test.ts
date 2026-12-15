import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "bun:test";
import { waitFor } from "../../../test-utils/bun.js";
import { signalGroup } from "../../../test-utils/opencode-process.js";

// The checkout's layout: the runner finds the daemon in src/server, the restart status in
// runtime.ts beside it, and ArkType's preload at the root's scripts/, which the stand-in records it ran.
async function devRunnerFixture(daemonSource: (marker: (name: string) => string) => string) {
  const root = await mkdtemp(join(tmpdir(), "hoorse-dev-runner-"));
  const scripts = join(root, "packages", "server", "scripts");
  const server = join(root, "packages", "server", "src", "server");
  const bin = join(root, "bin");
  await mkdir(scripts, { recursive: true });
  await mkdir(server, { recursive: true });
  await mkdir(join(root, "scripts"));
  await mkdir(bin);
  await copyFile(new URL("./dev-runner.ts", import.meta.url), join(scripts, "dev-runner.ts"));
  await copyFile(new URL("../src/server/runtime.ts", import.meta.url), join(server, "runtime.ts"));
  await writeFile(
    join(root, "scripts", "arktype-preload.ts"),
    `(globalThis as Record<string, unknown>).preloaded = true;\n`,
  );
  await writeFile(join(bin, "bun"), "#!/bin/sh\nexit 99\n", { mode: 0o755 });
  await writeFile(
    join(server, "daemon-process.ts"),
    daemonSource((name) => JSON.stringify(join(root, name))),
  );
  const child = Bun.spawn([process.execPath, join(scripts, "dev-runner.ts"), "--probe"], {
    cwd: root,
    detached: true,
    env: { ...process.env, PATH: bin + ":" + process.env.PATH, HOORSE_NODE_INSPECT: "0" },
    stdout: "pipe",
    stderr: "pipe",
  });
  const stdout = new Response(child.stdout).text();
  const stderr = new Response(child.stderr).text();
  return {
    root,
    child,
    stderr,
    async dispose() {
      signalGroup(child.pid, "SIGKILL");
      await Promise.allSettled([child.exited, stdout, stderr]);
      await rm(root, { recursive: true, force: true });
    },
  };
}

test("the dev runner forwards shutdown, waits for drain and returns the daemon's status using its own Bun", async () => {
  let fixture: Awaited<ReturnType<typeof devRunnerFixture>> | undefined;
  try {
    fixture = await devRunnerFixture(
      (marker) => `
      import { existsSync, writeFileSync } from "node:fs";
      process.on("SIGTERM", async () => {
        writeFileSync(${marker("signal")}, "SIGTERM");
        while (!existsSync(${marker("release")})) await Bun.sleep(5);
        process.exit(37);
      });
      writeFileSync(${marker("ready")}, JSON.stringify({ args: process.argv.slice(2), preloaded: globalThis.preloaded === true }));
      setInterval(() => {}, 1000);
    `,
    );
    const { root, child } = fixture;
    await waitFor(
      async () => {
        expect(child.exitCode).toBeNull();
        expect(JSON.parse(await readFile(join(root, "ready"), "utf8"))).toEqual({
          args: ["--probe"],
          preloaded: true,
        });
      },
      { timeout: 3000 },
    );
    child.kill("SIGTERM");
    await waitFor(async () => expect(await readFile(join(root, "signal"), "utf8")).toBe("SIGTERM"));
    expect(child.exitCode).toBeNull();
    await writeFile(join(root, "release"), "drained");
    expect(await child.exited).toBe(37);
    expect(await fixture.stderr).toBe("");
  } finally {
    await fixture?.dispose();
  }
});

// launchd relaunches the installed daemon when it exits to restart; the dev runner does the same.
test("the dev runner relaunches a daemon that exits to restart", async () => {
  let fixture: Awaited<ReturnType<typeof devRunnerFixture>> | undefined;
  try {
    const runs = join(tmpdir(), `hoorse-dev-runner-runs-${crypto.randomUUID()}`);
    fixture = await devRunnerFixture(
      () => `
      import { appendFileSync, readFileSync } from "node:fs";
      appendFileSync(${JSON.stringify(runs)}, "run\\n");
      if (readFileSync(${JSON.stringify(runs)}, "utf8").split("\\n").length < 3) process.exit(75);
      process.on("SIGTERM", () => process.exit(0));
      setInterval(() => {}, 1000);
    `,
    );
    const { child } = fixture;
    await waitFor(async () => expect(await readFile(runs, "utf8")).toBe("run\nrun\n"), {
      timeout: 5000,
    });
    expect(child.exitCode).toBeNull();
    child.kill("SIGTERM");
    expect(await child.exited).toBe(0);
    await rm(runs, { force: true });
  } finally {
    await fixture?.dispose();
  }
});
