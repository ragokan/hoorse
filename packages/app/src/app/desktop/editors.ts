// Zed and Finder: launched from the app over NSH's `process`. The list is fixed and
// nothing looks for an editor: a launch says whether it is there. The ways, in order: the editor's
// command, the tool in its app bundle, then LaunchServices (`open -b <bundle id>`), which finds the app
// wherever it is installed but carries no line; only when all fail does "Zed isn't installed" show.
//
// NSH differences (README "Open in editor"):
// - Commands run only when nsh.json `process.execute` grants them by exact name or path. It grants
//   `zed`, the /Applications Zed bundle tool and `open`; `~/Applications/<bundle tool>` and a
//   tool found on the login shell's PATH name places a grant can't, so those candidates run through the
//   local daemon's system launcher instead (`configureDesktopEditorLauncher`: the nshm's execFile with
//   the login-shell environment). Without that launcher they are skipped
//   (ERR_ACCESS_DENIED falls through like ENOENT) and LaunchServices still finds the app.
// - `open` runs by name (the grant), not `/usr/bin/open`, and `run`'s 10 s deadline ends it rather than
//   leaving it running; either way a launch still under way at the deadline counts as started.
// - The login-shell environment is applied before the first attempt (`ensureEnv`), so the bare
//   `zed` and the PATH candidates name the same editor a terminal would.
import { stat } from "fs/promises";
import { homedir } from "os";
import { run, spawn } from "process";
import { isMacOS } from "../platform/form-factor";
import { windowless } from "../window/windowless";

/** The editor the desktop app launches: the header's button and the file menus' "Open in Zed". Nothing checks whether it is installed: a click on a missing Zed answers with its own message. */
export type DesktopEditorId = "zed";

/** Shows a path in Finder. It is no editor and never opens a path, so it only reveals. */
export const FINDER_TARGET = { id: "finder", label: "Finder" } as const;

export interface OpenDesktopTargetInput {
  editorId: DesktopEditorId | typeof FINDER_TARGET.id;
  workspacePath: string;
  filePath?: string;
  line?: number;
  column?: number;
  /** Another host's SSH address. The paths are that host's, and only an editor opens them. */
  sshHost?: string;
}

/** What a launch may do on this machine; tests replace parts of it (`configureDesktopEditors`). */
export interface DesktopEditorRuntime {
  /** The desktop app runs here: macOS with windows (not a browser page, a phone or a tablet). */
  available: boolean;
  /** The home folder, for a leading `~`; null when the app may not read it. */
  home(): string | null;
  /** Whether the path exists; null where the app may not look (outside its fs grants). */
  pathExists(path: string): Promise<boolean | null>;
  /** Applies the login shell's environment (PATH) before a launch. */
  ensureEnv(): Promise<void>;
  /** The login shell PATH's entries (`:`-separated), or null when it is not known. */
  loginPath(): string | null;
  /**
   * Starts a command and throws (or rejects) its launch error, whose `code` is `ENOENT` for a missing
   * command and `ERR_ACCESS_DENIED` for one this runtime may not run.
   */
  spawnDetached(input: { command: string; args: readonly string[] }): void | Promise<void>;
  /**
   * Runs a short command and resolves with its exit code, or `null` when it was still running after a
   * bounded wait or a signal ended it. Rejects like `spawnDetached` (target.ts `runToExit`).
   */
  runToExit(input: { command: string; args: readonly string[] }): Promise<number | null>;
  /** Shows a path in Finder (`open -R`). */
  revealPath(path: string): Promise<void>;
}

function errorCode(error: unknown): unknown {
  return typeof error === "object" && error !== null && "code" in error ? (error as { code: unknown }).code : undefined;
}

/** Children until they exit: NSH frees a child's handle when its object is collected. */
const running = new Set<{ dispose(): void }>();

const nshRuntime: DesktopEditorRuntime = {
  // The platform contract, not `process.platform` (the runtime's machine: the Mac under a headless phone run).
  available: !windowless && isMacOS,
  async ensureEnv() {},
  loginPath() {
    return null;
  },
  home() {
    try {
      return homedir();
    } catch {
      return null;
    }
  },
  async pathExists(path) {
    try {
      await stat(path);
      return true;
    } catch (error) {
      const code = errorCode(error);
      return code === "ENOENT" || code === "ENOTDIR" ? false : null;
    }
  },
  spawnDetached({ command, args }) {
    const child = spawn(command, [...args]);
    running.add(child);
    child.on("exit", () => {
      running.delete(child);
      child.dispose();
    });
  },
  // runtime.ts waits 10 s (DEFAULT_EXIT_WAIT_MS) and then leaves the child running; NSH's `run` ends the
  // child at its deadline instead, which reads as `null` (a signal) all the same: a launch under way.
  async runToExit({ command, args }) {
    const out = await run(command, [...args], { timeoutMs: EXIT_WAIT_MS });
    return out.code ?? null;
  },
  async revealPath(path) {
    const out = await run("open", ["-R", path], { timeoutMs: 15_000 });
    if (out.code !== 0) throw new Error(out.stderr.trim() || `open exited with ${out.code}`);
  },
};

let overrides: Partial<DesktopEditorRuntime> = {};

/**
 * The system launcher the Mac app's local-daemon system registers (`configureLocalDaemonSystem` in
 * features/system): launches through its execFile with the login-shell environment, which can run
 * the candidates nsh.json's `process.execute` grants cannot name (a tool on the login PATH, the
 * tool in ~/Applications). Null where there is no such system; the NSH process spawns then stand.
 */
export interface DesktopEditorLauncher {
  ensureEnv(): Promise<void>;
  loginPath(): string | null;
  spawnDetached(input: { command: string; args: readonly string[] }): void | Promise<void>;
}

let launcher: DesktopEditorLauncher | null = null;

/** Registers the system launcher (the local daemon system does, at launch); returns the restore. */
export function configureDesktopEditorLauncher(next: DesktopEditorLauncher | null): () => void {
  const previous = launcher;
  launcher = next;
  return () => {
    launcher = previous;
  };
}

const runtime = (): DesktopEditorRuntime => ({
  ...nshRuntime,
  ...(launcher
    ? { ensureEnv: launcher.ensureEnv, loginPath: launcher.loginPath, spawnDetached: launcher.spawnDetached }
    : {}),
  ...overrides,
});

/** Replaces parts of the runtime (tests record launches and show the buttons headless). Returns the restore. */
export function configureDesktopEditors(next: Partial<DesktopEditorRuntime>): () => void {
  const previous = overrides;
  // A test that stubs the launches stubs LaunchServices too, unless it brings its own `runToExit`: the
  // real `open -b` would start the editor on the machine running the tests. The stub knows no app (ENOENT,
  // as a Mac without `open`), so every way fails and the editor "isn't installed".
  const launchServices: Partial<DesktopEditorRuntime> =
    next.spawnDetached && !next.runToExit && !overrides.runToExit
      ? { runToExit: async ({ command }) => Promise.reject(Object.assign(new Error(`spawn ${command} ENOENT`), { code: "ENOENT" })) }
      : {};
  overrides = { ...overrides, ...launchServices, ...next };
  return () => {
    overrides = previous;
  };
}

/** Whether this window is the desktop app, the only place an editor or Finder launches from. */
export function hasDesktopOpenBridge(): boolean {
  return runtime().available;
}

// ── launch-tool.ts ──────────────────────────────────────────────────────────────────────────────

/**
 * LaunchServices' tool. The source runs `/usr/bin/open`; nsh.json's `process.execute` grants `open` by
 * name (Reveal in Finder runs it too), and /usr/bin is on every Mac app's PATH.
 */
const OPEN_COMMAND = "open";
/** How long `runToExit` waits for `open` to end (runtime.ts DEFAULT_EXIT_WAIT_MS). */
const EXIT_WAIT_MS = 10_000;

/** A URL path with each segment percent-encoded, so a name can't end or change the path. */
function encodeUrlPath(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

/**
 * Starts the editor the first way that works. Nothing looks for it first: each way is a launch
 * attempt, and the attempt says whether the editor is there.
 *
 * 0. The login-shell environment is applied (`ensureEnv`), then the commands are named.
 * 1. The commands, in order. A command that is missing or not runnable here falls through to the
 *    next — ENOENT, EACCES (execvp skips a non-executable PATH entry the same way), ENOTDIR,
 *    ENOEXEC, and ERR_ACCESS_DENIED (a candidate this runtime's grants exclude); any other failure
 *    is the launch's own and ends it.
 * 2. LaunchServices, `open -b <bundle id> …`, which finds the app wherever it is installed. `open`
 *    exits non-zero for a bundle id it doesn't know, and `null` means it was still running when
 *    the wait ended, which is a launch under way.
 *
 * Every way failing means the editor isn't installed.
 */
async function launchEditor(
  rt: DesktopEditorRuntime,
  input: {
    commands: () => readonly string[];
    args: readonly string[];
    /** The arguments after `open`: `-b`, the bundle id, then paths or one editor link. */
    launchServicesArgs: readonly string[];
    notInstalled: string;
  },
): Promise<void> {
  await rt.ensureEnv();
  for (const command of input.commands()) {
    try {
      await rt.spawnDetached({ command, args: input.args });
      return;
    } catch (error) {
      const code = errorCode(error);
      if (code !== "ENOENT" && code !== "EACCES" && code !== "ENOTDIR" && code !== "ENOEXEC" && code !== "ERR_ACCESS_DENIED") throw error;
    }
  }
  let exitCode: number | null;
  try {
    exitCode = await rt.runToExit({ command: OPEN_COMMAND, args: input.launchServicesArgs });
  } catch (error) {
    if (errorCode(error) !== "ENOENT") throw error;
    throw new Error(input.notInstalled, { cause: error });
  }
  if (exitCode !== null && exitCode !== 0) throw new Error(input.notInstalled);
}

// ── targets/zed.ts ───────────────────────────────────────────────────────────

interface LaunchInput {
  workspacePath: string;
  filePath?: string;
  line?: number;
  column?: number;
}

interface SshLaunchInput extends LaunchInput {
  sshHost: string;
}

/** `path:line[:column]`, or the bare path when there is no line. */
function withPosition(filePath: string, input: LaunchInput): string {
  if (!input.line) return filePath;
  return input.column ? `${filePath}:${input.line}:${input.column}` : `${filePath}:${input.line}`;
}

/**
 * `ssh://host/path`. Zed decodes the URL's path once, so each segment is percent-encoded: a `#`,
 * `?` or `%` in a folder name would otherwise end or change the path.
 */
function zedSshUrl(sshHost: string, remotePath: string): string {
  return `ssh://${sshHost.toLowerCase()}${encodeUrlPath(remotePath)}`;
}

/**
 * `zed://ssh/<host>/<path>`, the link Zed documents for opening an SSH project
 * (https://zed.dev/docs/remote-development). LaunchServices hands it to Zed, which reads it as the
 * `ssh://` URL above.
 */
function zedSshLink(sshHost: string, remotePath: string): string {
  return `zed://ssh/${sshHost.toLowerCase()}${encodeUrlPath(remotePath)}`;
}

/**
 * `open -b <bundle id> <workspace> [<file>]`. LaunchServices carries paths, not a position, so a file
 * opens without its line.
 */
function launchServicesPaths(bundleId: string, input: LaunchInput): string[] {
  return ["-b", bundleId, input.workspacePath, ...(input.filePath ? [input.filePath] : [])];
}

/**
 * The commands in order: the bare command, the same editor at each absolute directory of the login shell's PATH, then the tool
 * inside the app bundle in /Applications and in ~/Applications (what the command links to).
 */
function commandCandidates(name: string, bundledTool: string, home: string | null, loginPath: string | null): string[] {
  const candidates = [name];
  for (const dir of (loginPath ?? "").split(":")) {
    if (!dir.startsWith("/")) continue;
    const candidate = `${dir}/${name}`;
    if (!candidates.includes(candidate)) candidates.push(candidate);
  }
  candidates.push(`/Applications/${bundledTool}`);
  if (home) candidates.push(`${home}/Applications/${bundledTool}`);
  return candidates;
}

const ZED_COMMAND = "zed";
const ZED_BUNDLED_TOOL = "Zed.app/Contents/MacOS/cli";
const ZED_BUNDLE_ID = "dev.zed.Zed";
const ZED_NOT_INSTALLED = "Zed isn't installed";

/** `zed <workspace> [<file>[:<line>[:<column>]]]`. */
function zedLaunchArgs(input: LaunchInput): string[] {
  if (!input.filePath) return [input.workspacePath];
  return [input.workspacePath, withPosition(input.filePath, input)];
}

/** `open -b dev.zed.Zed <workspace> [<file>]` (no line: LaunchServices carries paths only). */
function zedLaunchServicesArgs(input: LaunchInput): string[] {
  return launchServicesPaths(ZED_BUNDLE_ID, input);
}

/**
 * `zed ssh://<host>/<folder> [ssh://<host>/<file>[:<line>[:<column>]]]`. Zed takes every URL of one
 * connection as one request and finds out whether a path is a folder once it is connected. The user
 * and port come from `~/.ssh/config`, which Zed's own `ssh` reads; Zed installs its server on a host
 * that has none and asks for host keys and passwords in its window.
 */
function zedSshLaunchArgs(input: SshLaunchInput): string[] {
  const folder = zedSshUrl(input.sshHost, input.workspacePath);
  if (!input.filePath) return [folder];
  return [folder, withPosition(zedSshUrl(input.sshHost, input.filePath), input)];
}

/** `open -b dev.zed.Zed zed://ssh/<host>/<folder> [zed://ssh/<host>/<file>[:<line>[:<column>]]]`. */
function zedSshLaunchServicesArgs(input: SshLaunchInput): string[] {
  const folder = zedSshLink(input.sshHost, input.workspacePath);
  if (!input.filePath) return ["-b", ZED_BUNDLE_ID, folder];
  return ["-b", ZED_BUNDLE_ID, folder, withPosition(zedSshLink(input.sshHost, input.filePath), input)];
}

// ── registry.ts ─────────────────────────────────────────────────────────────────────────────────

// A hostname or IPv4 address. It starts with a letter or digit, so ssh can't read it as an option.
const SSH_HOST = /^[a-z0-9][a-z0-9.-]{0,252}$/i;

/** `Buffer.from(hex, "hex").toString("utf8")`: the bytes of the leading hex pairs. */
function hexPrefixToUtf8(hex: string): string {
  const pairs = hex.match(/^(?:[0-9a-f]{2})*/i)?.[0] ?? "";
  const bytes = new Uint8Array(pairs.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(pairs.slice(i * 2, i * 2 + 2), 16);
  return new TextDecoder().decode(bytes);
}

/**
 * Remote - SSH (0.128, `HostInfo.parse`) first reads an authority as hex-encoded JSON, and takes
 * the user, the host and an unquoted, shell-evaluated port from an object with `hostName`.
 * `Buffer.from(…, "hex")` stops at the first non-hex pair, so a hex prefix decodes too. Refuse
 * any object or array that reading yields, whatever its keys, and any JSON from an all-hex host.
 * A prefix that reads as a number stays allowed: `34.1.2.3` reads as `4`.
 */
function readsAsRemoteSshJson(host: string): boolean {
  let decoded: unknown;
  try {
    decoded = JSON.parse(hexPrefixToUtf8(host));
  } catch {
    return false;
  }
  return /^[0-9a-f]+$/i.test(host) || (typeof decoded === "object" && decoded !== null);
}

/**
 * An absolute path on the other host, without `~` (this Mac would expand it), `.`, `..` or empty
 * segments, control characters, or `:`, which Zed reads as a line or column.
 */
function isSshPath(value: string): boolean {
  if (!value.startsWith("/") || /[\p{Cc}:]/u.test(value)) return false;
  const segments = value.slice(1).split("/");
  return segments.every((segment, index) => segment !== "." && segment !== ".." && (segment !== "" || index === segments.length - 1));
}

function expandHomePath(path: string, home: string | null): string {
  if (!home) return path;
  if (path === "~") return home;
  return path.startsWith("~/") ? `${home}/${path.slice(2)}` : path;
}

/**
 * Opens a folder, and a file in it, in Zed; Finder reveals the path. Another host's
 * paths open over SSH as they are: this Mac neither expands nor checks them. Rejects with a message
 * for people ("Zed isn't installed", "Path does not exist: …").
 */
export async function openDesktopTarget(request: OpenDesktopTargetInput): Promise<void> {
  const rt = runtime();
  if (!rt.available) throw new Error("Desktop editor bridge is unavailable");
  const { sshHost } = request;
  if (sshHost !== undefined) {
    if (!SSH_HOST.test(sshHost) || readsAsRemoteSshJson(sshHost)) throw new Error("This host's address can't be used over SSH");
    for (const targetPath of [request.workspacePath, request.filePath]) {
      if (targetPath !== undefined && !isSshPath(targetPath)) throw new Error(`This path can't open over SSH: ${targetPath}`);
    }
    if (request.editorId === FINDER_TARGET.id) throw new Error("This target opens only paths on this Mac");
    const sshInput = { ...request, sshHost };
    await launchEditor(rt, {
      commands: () => commandCandidates(ZED_COMMAND, ZED_BUNDLED_TOOL, rt.home(), rt.loginPath()),
      args: zedSshLaunchArgs(sshInput),
      launchServicesArgs: zedSshLaunchServicesArgs(sshInput),
      notInstalled: ZED_NOT_INSTALLED,
    });
    return;
  }
  // Assistant replies name folders like `~/Downloads/x`; expand them before the absolute-path guard.
  const home = rt.home();
  const input = {
    ...request,
    workspacePath: expandHomePath(request.workspacePath, home),
    filePath: request.filePath === undefined ? undefined : expandHomePath(request.filePath, home),
  };
  if (!input.workspacePath.startsWith("/")) throw new Error("Editor target folder path must be an absolute local path");
  if ((await rt.pathExists(input.workspacePath)) === false) throw new Error(`Path does not exist: ${input.workspacePath}`);
  if (input.filePath) {
    if (!input.filePath.startsWith("/")) throw new Error("Editor target file path must be an absolute local path");
    if ((await rt.pathExists(input.filePath)) === false) throw new Error(`Path does not exist: ${input.filePath}`);
  }
  if (input.editorId === FINDER_TARGET.id) {
    await rt.revealPath(input.workspacePath);
    return;
  }
  await launchEditor(rt, {
    commands: () => commandCandidates(ZED_COMMAND, ZED_BUNDLED_TOOL, rt.home(), rt.loginPath()),
    args: zedLaunchArgs(input),
    launchServicesArgs: zedLaunchServicesArgs(input),
    notInstalled: ZED_NOT_INSTALLED,
  });
}