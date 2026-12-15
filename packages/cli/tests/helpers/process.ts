import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { waitFor as waitForAssertion } from "../../../../test-utils/bun";
import { runLocalHoorse } from "./local-cli.ts";

export function isProcessRunning(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** The given processes that still run: a zombie has ended, though it still has its PID. */
export function running(pids: number[]): number[] {
  if (pids.length === 0) return [];
  const ps = Bun.spawnSync(["/bin/ps", "-o", "pid=,stat=", "-p", pids.join(",")]);
  return ps.stdout
    .toString()
    .trim()
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    .filter(([pid, stat]) => pid && stat && !stat.startsWith("Z"))
    .map(([pid]) => Number(pid));
}

export const waitFor = (
  check: () => Promise<boolean> | boolean,
  timeout: number,
  message: string,
  interval = 100,
) =>
  waitForAssertion(
    async () => {
      if (!(await check())) throw new Error(message);
    },
    { timeout, interval },
  );

export interface DaemonStatus {
  localDaemon: string | null;
  connectedDaemon: string | null;
  pid: number | null;
}

export async function readDaemonStatus(hoorseHome: string): Promise<DaemonStatus> {
  const unknown = { localDaemon: null, connectedDaemon: null, pid: null };
  const result = await runLocalHoorse(["daemon", "status", "--home", hoorseHome, "--json"], {
    ...process.env,
    HOORSE_HOME: hoorseHome,
  });
  if (result.exitCode !== 0) return unknown;
  try {
    const parsed = JSON.parse(result.stdout.toString()) as Record<string, unknown>;
    const text = (value: unknown) => (typeof value === "string" ? value : null);
    return {
      localDaemon: text(parsed.localDaemon),
      connectedDaemon: text(parsed.connectedDaemon),
      pid:
        typeof parsed.pid === "number" && Number.isInteger(parsed.pid) && parsed.pid > 0
          ? parsed.pid
          : null,
    };
  } catch {
    return unknown;
  }
}

/** The daemon's captured output followed by the durable daemon log. */
export async function readCapturedDaemonLogs(
  hoorseHome: string,
  recentLogs: string,
): Promise<string> {
  const durableLogs = await readFile(join(hoorseHome, "daemon.log"), "utf8").catch(() => "");
  return `${recentLogs}\n${durableLogs}`;
}
