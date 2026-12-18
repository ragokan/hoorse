import { test } from "bun:test";
import assert from "node:assert";
import type { ChildProcess } from "node:child_process";

import { getAvailablePort } from "../../../test-utils/ports";
import { startDaemonProcess } from "./helpers/test-daemon.ts";
import { readDaemonStatus, waitFor } from "./helpers/process.ts";
import { testDirectory } from "./helpers/cleanup.ts";

test("23-daemon-sigint", async () => {
  /**
   * Regression: a single SIGINT sent to the daemon must allow graceful daemon lifecycle shutdown
   * to complete (no early forced exit path).
   */

  function signalProcessGroup(pid: number, signal: NodeJS.Signals): boolean {
    if (!Number.isInteger(pid) || pid <= 0) {
      return false;
    }

    try {
      process.kill(-pid, signal);
      return true;
    } catch {
      return false;
    }
  }

  interface ExitResult {
    code: number | null;
    signal: NodeJS.Signals | null;
  }

  function waitForProcessExit(processRef: ChildProcess, timeoutMs: number): Promise<ExitResult> {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        reject(new Error("timed out waiting for process exit"));
      }, timeoutMs);

      processRef.once("exit", (code, signal) => {
        clearTimeout(timeout);
        resolve({ code, signal });
      });
    });
  }

  const port = await getAvailablePort();
  const hoorseHome = await testDirectory("hoorse-sigint-daemon-");
  const { daemonProcess, logs } = await startDaemonProcess(hoorseHome, port);

  const exitPromise = waitForProcessExit(daemonProcess, 30000);
  const signaledGroup = signalProcessGroup(daemonProcess.pid ?? -1, "SIGINT");
  if (!signaledGroup) {
    daemonProcess.kill("SIGINT");
  }

  const exit = await exitPromise;
  assert.strictEqual(exit.signal, null, `daemon should exit cleanly, got signal=${exit.signal}`);
  assert.strictEqual(exit.code, 0, `daemon should exit with status 0, got code=${exit.code}`);

  await waitFor(
    async () => {
      const status = await readDaemonStatus(hoorseHome);
      return status.localDaemon === "stopped";
    },
    15000,
    "daemon status did not transition to stopped after SIGINT",
  );

  assert(
    !logs().includes("Forcing exit..."),
    `daemon entered forced-exit path during single SIGINT:\n${logs()}`,
  );
  assert(
    !logs().includes("Forcing shutdown - HTTP server didn't close in time"),
    `daemon hit shutdown timeout during single SIGINT:\n${logs()}`,
  );

  if (logs().trim().length === 0) {
    console.log("(no daemon logs captured)");
  }
}, 120_000);
