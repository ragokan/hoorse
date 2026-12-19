import { execFile } from "node:child_process";
import { readFile, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { writeFileAtomicSync } from "cc-proxy/control";

const ps = promisify(execFile);
const transportToken = "OPENCODE_IMPROVED_CLAUDE_TRANSPORT";

function recordPath(options: string, sessionID: string) {
  if (!/^ses_[\w-]+$/u.test(sessionID)) return undefined;
  return join(dirname(options), `${sessionID}.transport`);
}

export function rememberTransport(options: string, sessionID: string, env: Record<string, string>) {
  const path = recordPath(options, sessionID);
  if (!path) return;
  // The wrapper, cc-proxy and Claude exec into the same PID. Bind the record to this
  // launch so neither a stale record nor a reused PID can select an unrelated process.
  const token = crypto.randomUUID();
  try {
    writeFileAtomicSync(path, `${process.pid} ${token}`, { mode: 0o600 });
    env[transportToken] = token;
  } catch {
    // The scratch record must never prevent the launcher from starting Claude.
  }
}

export async function closeTransport(options: string, sessionID: string) {
  const path = recordPath(options, sessionID);
  if (!path) return;
  let record: string | undefined;
  try {
    record = await readFile(path, "utf8");
    const match = /^([1-9][0-9]+) ([a-f0-9-]{36})$/u.exec(record);
    if (!match) return;
    const [, pid, token] = match;
    const { stdout } = await ps("/bin/ps", ["eww", "-p", pid, "-o", "ppid=", "-o", "command="], {
      timeout: 1_000,
    });
    if (Number(stdout.trimStart().split(/\s/u, 1)[0]) !== process.pid) return;
    if (stdout.trimEnd().split(/\s+/u).includes(`${transportToken}=${token}`))
      process.kill(Number(pid), "SIGTERM");
  } catch {
    // Native Claude may already have exited.
  } finally {
    if (record && (await readFile(path, "utf8").catch(() => undefined)) === record)
      await unlink(path).catch(() => {});
  }
}
