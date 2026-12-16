import { access, constants, stat } from "node:fs/promises";
import path from "node:path";

/** What a Trash command wrote; `exitCode` is null when a signal ended it. */
interface TrashCommandResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
}

/** Runs `executable` with `args` directly (no shell). */
type TrashCommandRunner = (executable: string, args: string[]) => Promise<TrashCommandResult>;

/**
 * How Files' Delete finds and runs the platform's Trash command. The defaults use this machine;
 * tests inject a stand-in so they never touch the real Trash or real files.
 */
export interface FileDeleteEnvironment {
  /** Defaults to `process.platform`. */
  platform?: NodeJS.Platform;
  /** Whether `absolutePath` is an executable file. Defaults to access(X_OK). */
  isExecutable?: (absolutePath: string) => boolean | Promise<boolean>;
  /** The absolute path of `name` on PATH, or null. Defaults to scanning `process.env.PATH`. */
  findOnPath?: (name: string) => string | null | Promise<string | null>;
  /** Runs the Trash command; tests inject a stand-in. */
  runCommand?: TrashCommandRunner;
}

export interface TrashCommand {
  /** Absolute executable path. */
  executable: string;
  /** Arguments before the target path. */
  args: string[];
}

async function defaultIsExecutable(absolutePath: string): Promise<boolean> {
  try {
    if (!(await stat(absolutePath)).isFile()) return false;
    await access(absolutePath, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function defaultFindOnPath(name: string): string | null {
  const searchPath = process.env.PATH;
  if (!searchPath) return null;
  const directories = searchPath.split(path.delimiter).filter(Boolean);
  if (!directories.length) return null;
  return Bun.which(name, { PATH: directories.join(path.delimiter) });
}

async function defaultRunCommand(executable: string, args: string[]): Promise<TrashCommandResult> {
  let child: Bun.Subprocess<"ignore", "pipe", "pipe">;
  try {
    child = Bun.spawn([executable, ...args], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (typeof code === "string" && code.startsWith("E")) {
      throw Object.assign(new Error(`spawn ${executable} ${code}`), { code });
    }
    throw error;
  }
  const [stdout, stderr] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  await child.exited;
  return { exitCode: child.exitCode, stdout, stderr };
}

/**
 * The Trash command for this platform, or null when entries are deleted permanently: macOS
 * `/usr/bin/trash` when it exists, Linux `gio trash` when gio is on PATH.
 */
export async function resolveTrashCommand(
  environment: FileDeleteEnvironment = {},
): Promise<TrashCommand | null> {
  const platform = environment.platform ?? process.platform;
  const isExecutable = environment.isExecutable ?? defaultIsExecutable;
  if (platform === "darwin") {
    return (await isExecutable("/usr/bin/trash"))
      ? { executable: "/usr/bin/trash", args: [] }
      : null;
  }
  if (platform === "linux") {
    const gio = await (environment.findOnPath ?? defaultFindOnPath)("gio");
    return gio ? { executable: gio, args: ["trash"] } : null;
  }
  return null;
}

/** Whether Files' Delete moves entries to the Trash on this machine. */
export async function trashDeletionAvailable(
  environment: FileDeleteEnvironment = {},
): Promise<boolean> {
  return (await resolveTrashCommand(environment)) !== null;
}

/**
 * Moves `targetPath` to the Trash with `command`. Returns an error message on failure and null on
 * success; a failure is reported as-is and never falls back to permanent deletion.
 */
export async function trashEntry(
  command: TrashCommand,
  targetPath: string,
  environment: FileDeleteEnvironment = {},
): Promise<string | null> {
  const run = environment.runCommand ?? defaultRunCommand;
  try {
    const result = await run(command.executable, [...command.args, targetPath]);
    if (result.exitCode === 0) return null;
    const detail = result.stderr.trim() || result.stdout.trim();
    return detail || `The Trash command failed (exit code ${result.exitCode ?? "unknown"})`;
  } catch (error) {
    const message = error instanceof Error && error.message ? error.message : String(error);
    return message || "The Trash command failed";
  }
}
