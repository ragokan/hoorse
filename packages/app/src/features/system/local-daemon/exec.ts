// Node's `execFile` as the ported modules use it, over the nshm's `execFile` (which never rejects and
// says how the command ran): the error Node's callback would get, from that answer.
import type { ExecOptions, ExecResult } from "hoorse-local-daemon";

export type { ExecOptions, ExecResult };

/** `HoorseLocalDaemon.execFile`. */
export type ExecFile = (file: string, args: string[], options?: ExecOptions | null) => Promise<ExecResult>;

/** What Node's `ExecFileException` carries that the ported modules read. */
export interface ExecFileError extends Error {
  /** The exit status for a command that failed, else the OS's (`ENOENT`) or Node's code. */
  code?: number | string | null;
  /** Node ended the command (its `timeout`). */
  killed?: boolean;
  signal?: string | null;
}

/**
 * The error Node's `execFile` callback gets for this answer, or null when the command exited 0. As
 * Node: a command that couldn't start is `spawn <file> <CODE>`; one past `maxBuffer` is
 * ERR_CHILD_PROCESS_STDIO_MAXBUFFER; any other failure (an exit status, a signal, the deadline) is
 * `Command failed: <cmd>\n<stderr>` with the exit status as its code, `killed` when the deadline
 * ended it.
 */
export function execFileError(file: string, args: string[], result: ExecResult): ExecFileError | null {
  if (result.spawnError) {
    return Object.assign(new Error(`spawn ${file} ${result.spawnError}`), {
      code: result.spawnError,
      errno: result.spawnError,
      syscall: `spawn ${file}`,
      path: file,
    });
  }
  if (result.maxBufferExceeded) {
    return Object.assign(new RangeError("stdout maxBuffer length exceeded"), { code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" });
  }
  const exitCode = result.exitCode ?? null;
  if (exitCode === 0 && !result.timedOut) return null;
  const cmd = [file, ...args].join(" ");
  return Object.assign(new Error(`Command failed: ${cmd}\n${result.stderr}`), {
    code: exitCode,
    killed: result.timedOut,
    signal: result.signal ?? null,
    cmd,
  });
}
