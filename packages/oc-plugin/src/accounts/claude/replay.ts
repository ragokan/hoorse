import { lstatSync, readdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";

/**
 * The launcher replays the SDK's initialization message to cc-proxy through a private temp file
 * that its Bash feeder opens and unlinks within milliseconds. A launch killed in between, or a
 * Bash that never ran the feeder, leaves the file behind. The name carries the launcher's PID,
 * which execve keeps for the whole life of the process that becomes cc-proxy and then Claude.
 */
export const REPLAY_FILE =
  /^cc-proxy-(\d+)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.init$/;

/** True only when no process has this PID; a process we may not signal still exists. */
export function vanished(pid: number) {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "ESRCH";
  }
}

/**
 * Remove this user's replay files whose launcher is provably gone. Age proves nothing: a launcher
 * suspended between writing and opening its file is old and alive, and keeps it. A reused PID
 * only leaves a stale file in place, never deletes a live one.
 */
export function sweepStaleReplays(dir: string) {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  const uid = process.getuid?.();
  for (const name of names) {
    const match = REPLAY_FILE.exec(name);
    if (!match || !vanished(Number(match[1]))) continue;
    const path = join(dir, name);
    try {
      const stat = lstatSync(path);
      if (stat.isFile() && stat.uid === uid) unlinkSync(path);
    } catch {
      // Another launch removed it, or it is not ours to remove.
    }
  }
}
