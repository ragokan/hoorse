// The controller wired to the system.
// This module is the main process, Node is the `hoorse-local-daemon` nshm (`LocalDaemonSystem`,
// the Rust fake in headless runs), `process.env` is `processEnv` (the nshm's `hostEnv()`, then the
// login shell's), the user data directory is NSH's `process.dataDir`, and the status broadcast to
// the windows is `onLocalDaemonStatus`. Only the Mac app configures it (`configureLocalDaemonSystem`);
// elsewhere `localDaemonAvailable()` is false and nothing here runs.
import os from "os";
import process from "process";
import type { HoorseLocalDaemonModule } from "hoorse-local-daemon";
import { setLocalDaemonHome } from "../../../core/hosts/discovery";
import { DESKTOP_PROFILE } from "./desktop-profile";
import { localDaemonCliEnv, resolveLocalDaemonIdentity, type ProcessEnv } from "./daemon-identity";
import { readDaemonLock, readLiveDaemonLock } from "./daemon-lock";
import {
  createDesktopSettingsCommandHandlers,
  type DesktopCommandHandler,
} from "./desktop-settings-commands";
import { createDesktopSettingsStore, type DesktopSettingsStore } from "./desktop-settings";
import { execFileError } from "./exec";
import { daemonStartRefusal } from "./listen-guard";
import { createLocalDaemon, type LocalDaemon, type LocalDaemonStatus } from "./local-daemon";
import { configureDesktopEditorLauncher } from "../../../app/desktop/editors";
import { ensureLoginShellEnv, resetLoginShellEnv, runShellWith, type LoginShellEnvDependencies } from "./login-shell-env";
import { createOwnerStore } from "./owner-store";
import { readServiceMainPid } from "./service-owner";
import { resolveUserBinary } from "./user-binary";

/** What the controller needs of the Mac: the `hoorse-local-daemon` nshm, or its fake. */
export type LocalDaemonSystem = HoorseLocalDaemonModule;

/** Where the fake Mac of headless runs keeps the app's data: NSH's headless runner has no data folder. */
const FAKE_DATA_DIR = "/Users/fake/Library/Application Support/Hoorse";

let system: LocalDaemonSystem | null = null;
let userDataPath: string | null = null;
/** `process.env` of the source's main process: the app's own environment, then the login shell's. */
let processEnv: ProcessEnv = {};

/**
 * How long to wait for an editor CLI to report a spawn failure before its launch counts as
 * started. The spawn itself answers within milliseconds; a CLI still running after this has
 * handed off to the editor and is left detached (never killed), as the source's detached spawn.
 */
const EDITOR_SPAWN_GRACE_MS = 2_000;

/** The login shell's environment through the current system (the deps `getLocalDaemon` resolves it with). */
function loginShellDeps(): LoginShellEnvDependencies {
  const { system: sys } = requireSystem();
  return {
    env: processEnv,
    runShell: runShellWith((file, args, options) => sys.execFile(file, args, options)),
    userInfo: () => ({ shell: sys.userShell() }),
  };
}

/**
 * Editor launches through this system (desktop/editors.ts `configureDesktopEditorLauncher`): the
 * login shell's environment first (its PATH), then the editor CLI by execFile with that
 * environment, which runs the candidates nsh.json's `process.execute` grants cannot name (a tool
 * on the login PATH, the tool in ~/Applications). The CLI is never killed: a spawn failure
 * surfaces at once and falls through; a CLI still running after the grace has handed off and
 * keeps running detached, exactly as the source's spawn does.
 */
function editorLauncher(): { ensureEnv(): Promise<void>; loginPath(): string | null; spawnDetached(input: { command: string; args: readonly string[] }): Promise<void> } {
  return {
    ensureEnv: () => ensureLoginShellEnv(loginShellDeps()),
    loginPath: () => processEnv.PATH ?? null,
    spawnDetached: async ({ command, args }) => {
      const sys = system;
      if (!sys) throw Object.assign(new Error(`spawn ${command} ENOENT`), { code: "ENOENT" });
      const launched = sys.execFile(command, [...args], { env: definedEnv(processEnv) });
      const result = await Promise.race([
        launched,
        new Promise<null>((resolve) => setTimeout(() => resolve(null), EDITOR_SPAWN_GRACE_MS)),
      ]);
      if (result?.spawnError) {
        throw Object.assign(new Error(`spawn ${command} ${result.spawnError}`), { code: result.spawnError });
      }
    },
  };
}

/**
 * The Mac app's system, once at launch (`loadNativeModules`): null leaves the feature unavailable.
 * The app's data folder is NSH's `process.dataDir`; the fake Mac (headless runs) gets one of its own.
 */
export function configureLocalDaemonSystem(next: LocalDaemonSystem | null): void {
  if (ownedCheck !== null) clearInterval(ownedCheck);
  ownedCheck = null;
  system = next;
  localDaemon = null;
  createdLocalDaemon = null;
  desktopSettingsStore = null;
  commandHandlers = null;
  resetLoginShellEnv();
  userDataPath = next ? (process.dataDir ?? (next.real() ? null : FAKE_DATA_DIR)) : null;
  processEnv = next ? { ...next.hostEnv() } : {};
  configureDesktopEditorLauncher(next ? editorLauncher() : null);
  // Prewarm the login-shell environment at boot (main.ts `void ensureLoginShellEnv()`), so the
  // first editor click does not wait on the user's shell. It caches; failures keep the host env.
  if (next && userDataPath !== null) void ensureLoginShellEnv(loginShellDeps());
}

/**
 * Milliseconds since the last system input event on this Mac (the nshm's `systemIdleMs`, the
 * source's `desktop_get_system_idle_time`): the client-activity heartbeat's activity signal,
 * or null where unavailable (not the Mac app, or a fake Mac in headless runs).
 */
export function readSystemIdleMs(): number | null {
  try {
    const idleMs = system?.systemIdleMs();
    return typeof idleMs === "number" && Number.isFinite(idleMs) && idleMs >= 0 ? idleMs : null;
  } catch {
    return null;
  }
}

/** Whether this app runs the local daemon: the Mac app with its nshm. */
export function localDaemonAvailable(): boolean {
  return system !== null && userDataPath !== null;
}

function requireSystem(): { system: LocalDaemonSystem; userDataPath: string } {
  if (!system || !userDataPath) throw new Error("The local daemon runs only in the Mac app.");
  return { system, userDataPath };
}

/** The home directory as Node's `os.homedir()` gives it: HOME, else the account's. */
function homedir(): string {
  return processEnv.HOME || os.homedir();
}

/** The daemon's own reason to refuse this start, described for this app's CLI, or null. */
function checkStartable(home: string): Promise<string | null> {
  const { system } = requireSystem();
  return daemonStartRefusal(home, DESKTOP_PROFILE.daemon.binaryName, (path) =>
    system.readTextFile(path),
  );
}

function parseCliJson(stdout: string): unknown {
  const start = stdout.search(/[[{]/);
  if (start < 0) throw new Error(`hoorse printed no JSON: ${stdout.trim().slice(0, 200)}`);
  return JSON.parse(stdout.slice(start));
}

function cliErrorMessage(stderr: string, fallback: string): string {
  try {
    const parsed = parseCliJson(stderr) as { error?: { message?: unknown }; message?: unknown };
    const message = parsed.error?.message ?? parsed.message;
    if (typeof message === "string" && message.trim()) return message.trim();
  } catch {
    // Not JSON; use the raw text.
  }
  return stderr.trim() || fallback;
}

/** An environment as `execFile` takes it: no unset names. */
function definedEnv(env: ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) if (value !== undefined) out[key] = value;
  return out;
}

async function runCli(input: {
  binary: string;
  args: string[];
  timeoutMs: number;
}): Promise<unknown> {
  const { system } = requireSystem();
  const result = await system.execFile(input.binary, input.args, {
    env: definedEnv(localDaemonCliEnv(DESKTOP_PROFILE, processEnv)),
    timeoutMs: input.timeoutMs,
    killSignal: "SIGTERM",
    maxBuffer: 32 * 1024 * 1024,
  });
  const error = execFileError(input.binary, input.args, result);
  if (error) {
    const fallback = error.killed
      ? `hoorse ${input.args.slice(0, 2).join(" ")} timed out`
      : error.message;
    throw new Error(cliErrorMessage(result.stderr, fallback));
  }
  return parseCliJson(result.stdout);
}

// `launchctl` answers at once; a stuck one must not hold up the status.
const SERVICE_QUERY_TIMEOUT_MS = 3_000;

async function runSupervisorCommand(file: string, args: string[]): Promise<string> {
  const { system } = requireSystem();
  const result = await system.execFile(file, args, {
    env: definedEnv(processEnv),
    timeoutMs: SERVICE_QUERY_TIMEOUT_MS,
  });
  const error = execFileError(file, args, result);
  if (error) throw error;
  return result.stdout;
}

const statusListeners = new Set<(status: LocalDaemonStatus) => void>();

/** The status pushes (main's `hoorse:event:local-daemon-status`). Returns the remover. */
export function onLocalDaemonStatus(listener: (status: LocalDaemonStatus) => void): () => void {
  statusListeners.add(listener);
  return () => statusListeners.delete(listener);
}

function broadcastStatus(status: LocalDaemonStatus): void {
  console.info("[local-daemon] status", JSON.stringify(status));
  for (const listener of [...statusListeners]) {
    try {
      listener(status);
    } catch (error) {
      console.error("[local-daemon] a status listener failed", error);
    }
  }
}

// How often the app looks for a crash of the daemon it started (LocalDaemon.checkOwned).
const OWNED_CHECK_INTERVAL_MS = 5_000;

let localDaemon: Promise<LocalDaemon> | null = null;
let createdLocalDaemon: LocalDaemon | null = null;
/** The crash check's timer: the source's `unref()`ed interval, which ends with the app's process here. */
let ownedCheck: ReturnType<typeof setInterval> | null = null;

/** Created after the login shell environment arrives, since HOORSE_HOME and PATH come from it. */
export function getLocalDaemon(): Promise<LocalDaemon> {
  const { system, userDataPath } = requireSystem();
  localDaemon ??= ensureLoginShellEnv(loginShellDeps()).then(() => {
    const identity = resolveLocalDaemonIdentity({
      profile: DESKTOP_PROFILE,
      env: processEnv,
      homedir: DESKTOP_PROFILE.channel === "beta" ? os.homedir() : homedir(),
    });
    console.info("[local-daemon] identity", JSON.stringify(identity));
    // Core finds the local daemon in the same home (its lock, config.json and credential).
    setLocalDaemonHome(identity.home);
    createdLocalDaemon = createLocalDaemon({
      home: identity.home,
      binaryName: identity.binaryName,
      readLock: (home) => readLiveDaemonLock(home, system),
      readLockFile: (home) => readDaemonLock(home, system),
      resolveBinary: () =>
        DESKTOP_PROFILE.channel === "beta"
          ? Promise.resolve(system.bundledBetaCli())
          : resolveUserBinary(identity.binaryName, homedir(), {
              path: processEnv.PATH,
              isExecutable: (file) => system.isExecutable(file),
            }),
      runCli,
      checkStartable,
      readServicePid: () => readServiceMainPid(runSupervisorCommand, identity.launchdLabel),
      strayStopCommands: DESKTOP_PROFILE.channel === "stable"
        ? undefined
        : [`${identity.binaryName} daemon stop --home ${JSON.stringify(identity.home)}`],
      owners: createOwnerStore(userDataPath, system),
      now: Date.now,
      onStatus: broadcastStatus,
      warn: (message, details) =>
        console.warn(`[local-daemon] ${message}`, JSON.stringify(details)),
    });
    const daemon = createdLocalDaemon;
    ownedCheck = setInterval(() => {
      daemon
        .checkOwned()
        .catch((error: unknown) => console.warn("[local-daemon] check failed", error));
    }, OWNED_CHECK_INTERVAL_MS);
    return daemon;
  });
  return localDaemon;
}

/** Synchronous, for the quit request: false until the controller exists. */
export function mayOwnLocalDaemon(): boolean {
  return createdLocalDaemon?.mayOwnDaemon() ?? false;
}

let desktopSettingsStore: DesktopSettingsStore | null = null;

/** `desktop-settings.json` in the app's data folder. */
export function getDesktopSettingsStore(): DesktopSettingsStore {
  const { system, userDataPath } = requireSystem();
  desktopSettingsStore ??= createDesktopSettingsStore({
    userDataPath,
    files: system,
    runWhileOpenDefault: DESKTOP_PROFILE.daemon.runWhileOpen,
  });
  return desktopSettingsStore;
}

async function isRunWhileOpenEnabled(): Promise<boolean> {
  return (await getDesktopSettingsStore().get()).daemon.runWhileOpen;
}

function ensureRunning(daemon: LocalDaemon): Promise<LocalDaemonStatus> {
  return daemon.ensureRunning();
}

/** Launch: start or adopt the daemon when the setting is on. */
export async function startLocalDaemonIfEnabled(): Promise<void> {
  if (!(await isRunWhileOpenEnabled())) return;
  await ensureRunning(await getLocalDaemon());
}

/** The setting changed: turning it on starts the daemon, off stops managing it. */
export async function applyRunWhileOpen(enabled: boolean): Promise<void> {
  const daemon = await getLocalDaemon();
  if (enabled) await ensureRunning(daemon);
  else await daemon.release();
}

/** The Start button: refused while the setting is off. */
export async function startLocalDaemonFromSettings(): Promise<LocalDaemonStatus> {
  const daemon = await getLocalDaemon();
  if (!(await isRunWhileOpenEnabled())) return daemon.status();
  return ensureRunning(daemon);
}

let commandHandlers: Record<string, DesktopCommandHandler> | null = null;

/**
 * commands.ts: what the app asks main for (`invokeDesktopCommand`), called directly here:
 * `get_desktop_settings`, `patch_desktop_settings`, `desktop_local_daemon_status`,
 * `desktop_local_daemon_start`.
 */
export function invokeDesktopCommand(
  command: string,
  args?: Record<string, unknown>,
): Promise<unknown> {
  commandHandlers ??= {
    ...createDesktopSettingsCommandHandlers({
      settingsStore: getDesktopSettingsStore(),
      onRunWhileOpenChange: (enabled) => {
        void applyRunWhileOpen(enabled).catch((error) =>
          console.error("[local-daemon] applying the setting failed", error),
        );
      },
    }),
    desktop_local_daemon_status: async () => (await getLocalDaemon()).status(),
    desktop_local_daemon_start: () => startLocalDaemonFromSettings(),
  };
  const handler = commandHandlers[command];
  if (!handler) return Promise.reject(new Error(`Unknown desktop command: ${command}`));
  try {
    return Promise.resolve(handler(args));
  } catch (error) {
    return Promise.reject(error);
  }
}
