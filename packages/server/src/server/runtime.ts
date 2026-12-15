import { fileURLToPath } from "node:url";

export const isCompiledBinary = typeof Bun !== "undefined" && Bun.main.startsWith("/$bunfs/");

export function compiledBinaryPath(): string {
  const executable = Bun.which(process.argv0);
  if (!executable) throw new Error(`Unable to resolve Hoorse executable: ${process.argv0}`);
  return executable;
}

/** ArkType's precompiler for a daemon process Bun runs from source (docs/protocol-validation.md). */
export const ARKTYPE_PRELOAD = fileURLToPath(
  new URL("../../../../scripts/arktype-preload.ts", import.meta.url),
);

/** What a Bun process running daemon source needs ahead of its entry. The binary is precompiled. */
export function sourceExecArgv(): string[] {
  return isCompiledBinary ? [] : ["--preload", ARKTYPE_PRELOAD];
}

export function daemonLaunchCommand(): { command: string; args: string[] } {
  if (isCompiledBinary) {
    return { command: compiledBinaryPath(), args: ["--hoorse-role=daemon"] };
  }
  const entry = fileURLToPath(new URL("./daemon-process.ts", import.meta.url));
  return { command: process.execPath, args: [...sourceExecArgv(), entry] };
}

/**
 * The status of a daemon that exits to be restarted. launchd's `KeepAlive` relaunches a daemon
 * that exits with anything but 0, and the dev runner relaunches on this one. A daemon
 * `hoorse daemon start` launched has nothing to relaunch it and starts its successor itself.
 */
export const DAEMON_RESTART_EXIT_CODE = 75;

/** Marks a daemon `hoorse daemon start` launched: it relaunches itself on a restart. */
export const DETACHED_DAEMON_FLAG = "--detached";
