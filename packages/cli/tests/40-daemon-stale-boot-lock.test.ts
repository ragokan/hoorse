import { test } from "bun:test";
import assert from "node:assert";
import { existsSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { uptime } from "node:os";
import { join } from "node:path";
import { runLocalHoorse } from "./helpers/local-cli.ts";
import { getAvailablePort } from "../../../test-utils/ports";
import { spawnTestProcess, testDirectory } from "./helpers/cleanup.ts";

test("40-daemon-stale-boot-lock", async () => {
  /**
   * Regression: a reboot reassigns the daemon's PID to an unrelated process. The lock
   * left behind must not make the daemon look like it is running, and must never be treated
   * as a handle on whatever now holds that PID.
   */

  const hoorseHome = await testDirectory("hoorse-stale-boot-lock-");
  const env = {
    HOORSE_HOME: hoorseHome,
  };

  // Stands in for the process that inherits the daemon's PID after a reboot. It records a
  // signal rather than dying of it, so a late delivery cannot slip past the assertion.
  const signalMarker = join(hoorseHome, "bystander-signalled");
  const bystander = spawnTestProcess(
    Bun.which("node")!,
    [
      "-e",
      `process.on("SIGTERM", () => require("node:fs").writeFileSync(${JSON.stringify(signalMarker)}, "SIGTERM"));` +
        `setTimeout(() => {}, 120_000);`,
    ],
    { stdio: "ignore" },
  );
  let bystanderExited = false;
  bystander.once("exit", () => {
    bystanderExited = true;
  });
  assert(bystander.pid, "bystander process should have a pid");

  try {
    const beforeThisBoot = new Date(Date.now() - uptime() * 1000 - 60 * 60_000);
    await writeFile(
      join(hoorseHome, "hoorse.pid"),
      JSON.stringify({
        pid: bystander.pid,
        startedAt: beforeThisBoot.toISOString(),
        hostname: "before-reboot",
        uid: process.getuid?.() ?? 0,
        // Nothing listens here: a status that probed the address would find no daemon.
        listen: `127.0.0.1:${await getAvailablePort()}`,
        heartbeat: true,
      }),
    );

    const statusResult = await runLocalHoorse(
      ["daemon", "status", "--home", hoorseHome, "--json"],
      env,
    );
    assert.strictEqual(
      statusResult.exitCode,
      0,
      `daemon status should succeed:\nstdout:\n${statusResult.stdout.toString()}\nstderr:\n${statusResult.stderr.toString()}`,
    );
    const status = JSON.parse(statusResult.stdout.toString()) as {
      localDaemon?: string;
      pid?: number | null;
    };
    assert.strictEqual(
      status.localDaemon,
      "stopped",
      `daemon left behind by a reboot should read as stopped, got: ${statusResult.stdout.toString()}`,
    );
    assert.strictEqual(status.pid, null, "status should not report the reused pid as the daemon");

    const stopResult = await runLocalHoorse(["daemon", "stop", "--home", hoorseHome], env);
    assert.strictEqual(
      stopResult.exitCode,
      0,
      `daemon stop should succeed:\nstdout:\n${stopResult.stdout.toString()}\nstderr:\n${stopResult.stderr.toString()}`,
    );
    assert.strictEqual(
      existsSync(signalMarker),
      false,
      "daemon stop must not signal the process that inherited the pid",
    );
    assert.strictEqual(bystanderExited, false, "the process that inherited the pid should survive");
  } finally {
    bystander.kill("SIGKILL");
    await rm(hoorseHome, { recursive: true, force: true });
  }
}, 120_000);
