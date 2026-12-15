// Run only by 49-test-cleanup-interrupted.test.ts. Its test starts processes, prints them, and waits
// to be interrupted; with CLEANUP_FIXTURE_EXIT set it exits the process instead, which leaves no time
// to stop a daemon, so it starts none. With CLEANUP_FIXTURE_STUBBORN set, a lock also names a process
// that ignores SIGTERM, which the cleanup stops only after its five seconds' grace.
import { test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { acquirePidLock } from "../../../server/src/server/pid-lock.ts";
import { collectProcessTree } from "../../../server/src/utils/process-tree.ts";
import { processOutput, spawnTestProcess, testDirectory } from "../helpers/cleanup.ts";
import { runLocalHoorse } from "../helpers/local-cli.ts";
import { readDaemonStatus, waitFor } from "../helpers/process.ts";

const exits = process.env.CLEANUP_FIXTURE_EXIT === "1";
const stubborn = process.env.CLEANUP_FIXTURE_STUBBORN === "1";

test("starts processes, then waits to be interrupted", async () => {
  const shell = spawnTestProcess("/bin/sh", ["-c", "sleep 600; true"], { stdio: "ignore" });
  let child = 0;
  await waitFor(
    () => {
      child = Number(
        Bun.spawnSync(["pgrep", "-P", String(shell.pid!)])
          .stdout.toString()
          .trim(),
      );
      return child > 0;
    },
    5_000,
    "the command never started its child",
  );
  const pids = [shell.pid!, child];
  if (!exits) {
    const home = await testDirectory("hoorse-cleanup-interrupted-");
    await mkdir(home, { recursive: true });
    await writeFile(
      join(home, "config.json"),
      `${JSON.stringify({ version: 1, daemon: { listen: "127.0.0.1:0" } })}\n`,
    );
    const started = await runLocalHoorse(["daemon", "start", "--home", home]);
    if (started.exitCode !== 0)
      throw new Error(`daemon start failed: ${started.stderr.toString()}`);
    let pid: number | null = null;
    await waitFor(
      async () => {
        const status = await readDaemonStatus(home);
        pid = status.localDaemon === "running" ? status.pid : null;
        return pid !== null;
      },
      20_000,
      "the daemon never ran",
    );
    pids.push(...(await collectProcessTree(pid!)).keys());
  }
  if (stubborn) {
    // Started by a process that exits at once, so only its lock leads the cleanup to it.
    const home = await testDirectory("hoorse-cleanup-stubborn-");
    const started = await processOutput(
      spawnTestProcess(
        process.execPath,
        [
          "-e",
          'const c = require("node:child_process").spawn(process.execPath, ["-e", "process.on(\\"SIGTERM\\", () => {}); setInterval(() => {}, 1000);"], { detached: true, stdio: "ignore" }); c.unref(); console.log(c.pid);',
        ],
        { stdio: ["ignore", "pipe", "ignore"] },
      ),
    );
    const pid = Number(started.stdout.toString().trim());
    await acquirePidLock(home, null, { ownerPid: pid });
    pids.push(pid);
  }
  console.log(`STARTED ${JSON.stringify(pids)}`);
  if (exits) process.exit(3);
  await new Promise(() => {});
}, 60_000);
