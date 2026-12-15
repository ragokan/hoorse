import { runLocalHoorse } from "./helpers/local-cli.ts";
import { test } from "bun:test";
import assert from "node:assert";
import type { ChildProcess } from "node:child_process";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";

import { getAvailablePort } from "../../../test-utils/ports";
import { testDaemonEnv } from "./helpers/test-daemon.ts";
import { removeWhenFileEnds, spawnTestProcess, testDirectory } from "./helpers/cleanup.ts";
import {
  isProcessRunning,
  readCapturedDaemonLogs,
  readDaemonStatus,
  waitFor,
} from "./helpers/process.ts";

test("22-daemon-stop", async () => {
  /**
   * Regression: `hoorse daemon stop` must stop a daemon for good: it drains, releases its lock
   * and nothing starts another in its place.
   */

  interface PidLockState {
    pid: number | null;
  }

  async function readPidLockState(hoorseHome: string): Promise<PidLockState> {
    const pidPath = join(hoorseHome, "hoorse.pid");

    try {
      const content = await readFile(pidPath, "utf-8");
      const parsed = JSON.parse(content) as { pid?: unknown };
      const pid =
        typeof parsed.pid === "number" && Number.isInteger(parsed.pid) && parsed.pid > 0
          ? parsed.pid
          : null;
      return { pid };
    } catch {
      return { pid: null };
    }
  }

  const port = await getAvailablePort();
  const hoorseHome = await testDirectory("hoorse-stop-daemon-");
  // A backstop for an interrupted run: the file-end cleanup removes it too, if the per-test cleanup is cut short.
  removeWhenFileEnds(hoorseHome);
  const cliRoot = join(import.meta.dirname, "..");

  let daemonProcess: ChildProcess | null = null;
  let recentDaemonLogs = "";

  try {
    daemonProcess = spawnTestProcess(process.execPath, ["../server/src/server/daemon-process.ts"], {
      cwd: cliRoot,
      env: testDaemonEnv(hoorseHome, port),
      stdio: ["ignore", "pipe", "pipe"],
    });

    daemonProcess.stdout?.on("data", (chunk) => {
      recentDaemonLogs = (recentDaemonLogs + chunk.toString()).slice(-8000);
    });
    daemonProcess.stderr?.on("data", (chunk) => {
      recentDaemonLogs = (recentDaemonLogs + chunk.toString()).slice(-8000);
    });

    await waitFor(
      async () => {
        const status = await readDaemonStatus(hoorseHome);
        return (
          status.localDaemon === "running" && status.pid !== null && isProcessRunning(status.pid)
        );
      },
      120000,
      "daemon did not become running in time",
    );

    const statusBeforeStop = await readDaemonStatus(hoorseHome);
    const daemonPid = statusBeforeStop.pid;
    assert.strictEqual(
      statusBeforeStop.localDaemon,
      "running",
      "daemon should be running before stop",
    );
    assert(daemonPid !== null, "daemon pid should exist once daemon starts");
    assert(isProcessRunning(daemonPid), "daemon process should be running");
    const pidLockBeforeStop = await readPidLockState(hoorseHome);
    assert.strictEqual(pidLockBeforeStop.pid, daemonPid, "pid lock should match status pid");
    assert.strictEqual(daemonPid, daemonProcess.pid, "pid lock pid should be the daemon process");

    const stopResult = await runLocalHoorse(
      ["daemon", "stop", "--home", String(hoorseHome), "--json"],
      { ...process.env, HOORSE_HOME: hoorseHome },
    );
    assert.strictEqual(
      stopResult.exitCode,
      0,
      `stop should succeed: ${stopResult.stderr.toString()}`,
    );
    const stopJson = JSON.parse(stopResult.stdout.toString()) as { action?: unknown };
    assert.strictEqual(stopJson.action, "stopped", "stop should report stopped action");

    await waitFor(
      async () => {
        const status = await readDaemonStatus(hoorseHome);
        return status.localDaemon === "stopped";
      },
      15000,
      "daemon status did not transition to stopped after stop",
    );

    if (daemonProcess.pid) {
      await waitFor(
        () => !isProcessRunning(daemonProcess!.pid ?? -1),
        15000,
        "daemon process remained running after stop",
      );
    }

    await Bun.sleep(1000);

    const pidAfterStop = await readPidLockState(hoorseHome);
    const respawned = pidAfterStop.pid !== null && isProcessRunning(pidAfterStop.pid);
    assert.strictEqual(
      respawned,
      false,
      `daemon respawned after stop (pid: ${pidAfterStop.pid ?? "unknown"})`,
    );

    const statusAfterStop = await readDaemonStatus(hoorseHome);
    assert.strictEqual(
      statusAfterStop.localDaemon,
      "stopped",
      "daemon should remain stopped after stop command",
    );
    const capturedDaemonLogs = await readCapturedDaemonLogs(hoorseHome, recentDaemonLogs);
    assert(
      capturedDaemonLogs.includes("daemon_received_SIGTERM"),
      `stop should log the shutdown reason, logs:\n${capturedDaemonLogs}`,
    );
    assert(
      capturedDaemonLogs.includes("Server closed"),
      `stop should run daemon cleanup before the daemon exits, logs:\n${capturedDaemonLogs}`,
    );
    assert(
      !capturedDaemonLogs.includes("cli_shutdown"),
      `daemon logs should not route shutdown by reason string:\n${capturedDaemonLogs}`,
    );
  } finally {
    if (daemonProcess?.pid && isProcessRunning(daemonProcess.pid)) {
      daemonProcess.kill("SIGTERM");
      await waitFor(
        () => !isProcessRunning(daemonProcess!.pid ?? -1),
        5000,
        "daemon cleanup timed out",
      ).catch(() => {
        daemonProcess?.kill("SIGKILL");
      });
    }

    await runLocalHoorse(["daemon", "stop", "--home", String(hoorseHome), "--force"], {
      ...process.env,
      HOORSE_HOME: hoorseHome,
    });
    await rm(hoorseHome, { recursive: true, force: true });
  }
}, 120_000);
