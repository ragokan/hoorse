import "@hoorse/protocol/arktype.config";
import { assertPrecompiled } from "@hoorse/protocol/precompiled";
import { formatListenTarget } from "@hoorse/protocol/listen-address";
import { initializeEnvironmentProxy } from "./network/environment-proxy.js";
import { createHoorseDaemon, type DaemonLifecycleIntent } from "./bootstrap.js";
import { loadConfig } from "./config.js";
import { removeDaemonSecretsFromEnvironment } from "./config-environment.js";
import { resolveHoorseHome } from "./hoorse-home.js";
import { createRootLogger } from "./logger.js";
import { DaemonProblemStore } from "./problem-log/store.js";
import { getProcessDiagnostics } from "./process-diagnostics.js";
import { clearStartFailure, recordStartFailure } from "./start-failure.js";
import { installProcessFailureCapture, type ProcessFailureCapture } from "./process-failures.js";
import { observePrivateModeFailures } from "./private-files.js";
import { readLogFileSettings } from "./log-file-settings.js";
import {
  appendDaemonLogRecord,
  createDurableLog,
  resolveDaemonLogFile,
  type DaemonLogFile,
} from "./daemon-log.js";
import {
  acquirePidLock,
  PidLockError,
  releasePidLock,
  updatePidLock,
  type PidLockInfo,
} from "./pid-lock.js";
import { daemonLogPath, spawnDetachedDaemon } from "./daemon-instance.js";
import { DAEMON_RESTART_EXIT_CODE, DETACHED_DAEMON_FLAG, daemonLaunchCommand } from "./runtime.js";
import { installedDaemonExtension } from "./extension.js";

// The daemon runs as one process. launchd's KeepAlive restarts a crashed or restarting
// `hoorse daemon run`; a daemon `hoorse daemon start` launched starts its own successor.

process.title = "Hoorse Daemon";

const SHUTDOWN_GRACE_MS = 10_000;
// Exit must not wait on a log that cannot be written.
const LOG_CLOSE_GRACE_MS = 2_000;
// A detached daemon that crashes starts its successor only after this much uptime, and a successor
// started after a crash starts none within the window: a daemon that keeps crashing stays down.
const CRASH_RELAUNCH_UPTIME_MS = 10_000;
const CRASH_LOOP_WINDOW_MS = 10 * 60_000;

interface DaemonArgs {
  detached: boolean;
  replaces: number | undefined;
  crashRelaunchedAt: number | undefined;
}

function parseArgs(argv: string[]): DaemonArgs {
  const number = (flag: string) => {
    const value = argv.find((arg) => arg.startsWith(flag))?.slice(flag.length);
    return value ? Number(value) : undefined;
  };
  return {
    detached: argv.includes(DETACHED_DAEMON_FLAG),
    replaces: number("--replaces="),
    crashRelaunchedAt: number("--crash-relaunched-at="),
  };
}

/** How a daemon that was asked to leave ends: a stop stays stopped, a restart comes back. */
interface Ending {
  kind: "stop" | "restart";
  reason: string;
}

// A failure before the log is open goes to stderr and to the log the launcher names.
function failStartup(message: string, home: string, logPath?: string): never {
  process.stderr.write(`${message}\n`);
  appendDaemonLogRecord(logPath ?? daemonLogPath(home), 60, message);
  process.exit(1);
}

/** Keeps a start failure for `hoorse daemon status`; recording it must not hide the failure. */
async function recordStartFailureSafely(hoorseHome: string, error: unknown): Promise<void> {
  try {
    await recordStartFailure(hoorseHome, error);
  } catch {
    // daemon.log already has the failure.
  }
}

// Set once the logger exists. A failure before that has nowhere to be recorded but stderr.
let failureCapture: ProcessFailureCapture | null = null;

async function main() {
  process.stdout.on("error", ignoreClosedOutput);
  process.stderr.on("error", ignoreClosedOutput);
  assertPrecompiled("The Hoorse daemon");
  const args = parseArgs(process.argv.slice(2));
  // A successor gets the environment this process started with.
  const launchEnv = { ...process.env };
  const hoorseHome = resolveHoorseHome();
  let logFile: DaemonLogFile;
  try {
    logFile = resolveDaemonLogFile(hoorseHome, readLogFileSettings(hoorseHome));
  } catch (error) {
    return failStartup(error instanceof Error ? error.message : String(error), hoorseHome);
  }

  let abandoned: PidLockInfo | null;
  try {
    abandoned = await acquirePidLock(hoorseHome, null, { replaces: args.replaces });
  } catch (error) {
    if (error instanceof PidLockError) return failStartup(error.message, hoorseHome, logFile.path);
    throw error;
  }

  const durableLog = createDurableLog(logFile, (message) => {
    process.stderr.write(`[Daemon] ${message}\n`);
  });
  const closeLog = () =>
    Promise.race([
      durableLog.close(),
      new Promise<void>((resolve) => setTimeout(resolve, LOG_CLOSE_GRACE_MS)),
    ]);
  const exit = (code: number): Promise<never> => closeLog().then(() => process.exit(code));
  const releaseLock = () =>
    releasePidLock(hoorseHome, { ownerPid: process.pid }).catch(() => {
      // A lock left behind names a process that has exited; the next start clears it.
    });
  // A dev terminal sees the log as it is written.
  const echo = process.stdout.isTTY === true;

  let config: ReturnType<typeof loadConfig>;
  let problemLog: DaemonProblemStore;
  try {
    config = loadConfig(hoorseHome, { env: launchEnv });
    removeDaemonSecretsFromEnvironment(process.env);
    problemLog = new DaemonProblemStore({ hoorseHome });
  } catch (error) {
    // A config the daemon refuses to load is a start failure too, so status says why.
    await recordStartFailureSafely(hoorseHome, error);
    await releaseLock();
    return failStartup(
      error instanceof Error ? error.message : String(error),
      hoorseHome,
      logFile.path,
    );
  }
  const logger = createRootLogger(
    { log: config.log },
    {
      problemLog,
      destination: {
        write(line: string) {
          durableLog.write(line);
          if (echo) process.stdout.write(line);
        },
        flush(callback?: () => void) {
          void (async () => {
            await durableLog.flush();
            callback?.();
          })();
        },
      },
    },
  );
  let ending: Ending | null = null;
  let listening = false;
  const startSuccessor = async (extraArgs: string[]): Promise<number | undefined> => {
    const launch = daemonLaunchCommand();
    const successor = await spawnDetachedDaemon({
      home: hoorseHome,
      command: launch.command,
      args: [...launch.args, DETACHED_DAEMON_FLAG, `--replaces=${process.pid}`, ...extraArgs],
      env: launchEnv,
    });
    successor.unref();
    return successor.pid;
  };
  // Nothing restarts a detached daemon that crashed, so it starts its successor itself.
  const crashExit = async (code: number): Promise<never> => {
    if (!args.detached || !listening || ending?.kind === "stop") return exit(code);
    const uptimeMs = Math.round(process.uptime() * 1000);
    const sinceRelaunchMs = Date.now() - (args.crashRelaunchedAt ?? 0);
    if (uptimeMs < CRASH_RELAUNCH_UPTIME_MS || sinceRelaunchMs < CRASH_LOOP_WINDOW_MS) {
      logger.error(
        { uptimeMs, crashRelaunchedAt: args.crashRelaunchedAt },
        "Not starting the next daemon after a crash so soon",
      );
      return exit(code);
    }
    try {
      // The lock without an endpoint reads as a restart, which the desktop app waits out.
      await updatePidLock(hoorseHome, { listen: null, serverId: null });
      const successorPid = await startSuccessor([`--crash-relaunched-at=${Date.now()}`]);
      logger.warn({ successorPid }, "Started the next daemon after a crash");
    } catch (err) {
      logger.error({ err }, "The next daemon could not be started after a crash");
    }
    return exit(code);
  };
  // Before the daemon starts: a rejection while it opens its listener must reach the log too.
  failureCapture = installProcessFailureCapture({ logger, exit: (code) => void crashExit(code) });
  process.stdout.write("[DaemonRunner] Starting daemon\n");
  if (abandoned?.listen) {
    // A crash or a SIGKILL leaves the lock behind; a stop or a restart does not.
    logger.warn({ previousPid: abandoned.pid }, "The previous daemon exited abnormally");
  }
  // A "private" file that could not be restricted may be readable by others: warn, but keep going.
  observePrivateModeFailures((failure) =>
    logger.warn(failure, "A private file's permissions could not be restricted"),
  );
  for (const variable of initializeEnvironmentProxy()) {
    appendDaemonLogRecord(logFile.path, 40, "Ignoring invalid or unsupported HTTP proxy variable", {
      variable,
    });
  }

  let daemon: Awaited<ReturnType<typeof createHoorseDaemon>> | null = null;

  /** Stops serving, then leaves as `wanted` says. */
  const end = (wanted: Ending, signal: string) => {
    if (ending) {
      // A stop during a restart wins: `hoorse daemon stop` must not leave a successor running.
      if (wanted.kind === "stop") ending.kind = "stop";
      logger.info(
        { signal, reason: wanted.reason, ...getProcessDiagnostics() },
        `${signal} received while shutdown is already in progress`,
      );
      return;
    }
    ending = wanted;
    logger.info(
      { signal, reason: wanted.reason, ...getProcessDiagnostics() },
      `${signal} received, shutting down gracefully...`,
    );
    let forcedTimer: ReturnType<typeof setTimeout> | undefined;
    const forced = new Promise<void>((resolve) => {
      forcedTimer = setTimeout(resolve, SHUTDOWN_GRACE_MS);
    }).then(() =>
      logger.warn(
        { signal, reason: wanted.reason, ...getProcessDiagnostics() },
        "Forcing shutdown - HTTP server didn't close in time",
      ),
    );
    const drained = (daemon?.stop() ?? Promise.resolve()).then(
      () => logger.info("Server closed"),
      (err: unknown) => logger.error({ err }, "Shutdown failed"),
    );
    void Promise.race([drained, forced]).then(() => {
      clearTimeout(forcedTimer);
      return leave(wanted);
    });
  };

  // `wanted` is the ending, which a stop can still turn from a restart into a stop.
  const leave = async (wanted: Ending): Promise<never> => {
    if (wanted.kind === "restart") {
      await updatePidLock(hoorseHome, { listen: null, serverId: null }).catch((err: unknown) => {
        // The lock keeps naming the old endpoint, so the next daemon reports this exit as a crash.
        logger.warn({ err }, "The lock could not be marked as restarting");
      });
    }
    if (wanted.kind === "stop") {
      await releaseLock();
      return exit(0);
    }
    if (!args.detached) {
      logger.info(
        { reason: wanted.reason },
        "Exiting for the service manager to restart the daemon",
      );
      return exit(DAEMON_RESTART_EXIT_CODE);
    }
    // Nothing manages this daemon, so it starts its successor, which takes the lock once this
    // process has exited.
    try {
      const successorPid = await startSuccessor([]);
      logger.info({ reason: wanted.reason, successorPid }, "Started the next daemon");
      return exit(0);
    } catch (err) {
      logger.error({ err }, "The next daemon could not be started");
      await releaseLock();
      return exit(1);
    }
  };

  const handleLifecycleIntent = (intent: DaemonLifecycleIntent) => {
    const fields = {
      clientId: intent.clientId,
      requestId: intent.requestId,
      reason: intent.reason,
    };
    // Written at once: tests synchronize on this line.
    appendDaemonLogRecord(logFile.path, 30, "Lifecycle intent dispatched", {
      type: intent.type,
      phase: "dispatched",
      ...fields,
    });
    end({ kind: "restart", reason: intent.reason }, `${intent.type} lifecycle intent`);
  };

  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.on(signal, () => end({ kind: "stop", reason: `daemon_received_${signal}` }, signal));
  }

  const failToStart = async (err: unknown, message: string): Promise<void> => {
    // A stop that arrives while the daemon starts ends it; that is no start failure.
    if (ending) return;
    logger.fatal({ err }, message);
    await recordStartFailureSafely(hoorseHome, err);
    await releaseLock();
    failureCapture?.logged(err);
    throw err;
  };

  try {
    const extension = installedDaemonExtension();
    daemon = await createHoorseDaemon(
      { ...config, onLifecycleIntent: handleLifecycleIntent },
      logger,
      { problemLog, ...(extension ? { extension } : {}) },
    );
  } catch (err) {
    return failToStart(err, "Daemon bootstrap failed");
  }
  // A stop that arrived during bootstrap ran before there was a daemon to stop.
  if (ending) return;

  let listen: string;
  try {
    await daemon.start();
    if (ending) return;
    const target = formatListenTarget(daemon.getListenTarget());
    if (!target) throw new Error("Daemon did not expose a listen target after startup");
    listen = target;
    await updatePidLock(hoorseHome, { listen, serverId: daemon.getServerId() });
    listening = true;
  } catch (err) {
    return failToStart(err, "Daemon failed to start listening");
  }
  process.stdout.write(`Listening on ${listen} (PID ${process.pid})\n`);
  try {
    await clearStartFailure(hoorseHome);
  } catch (err) {
    logger.warn({ err }, "The last start failure could not be cleared");
  }
}

// The program that started the daemon can close its end of stdout or stderr, as
// `hoorse daemon run | head -1` does. Drop the output nobody reads; daemon.log still has it.
function ignoreClosedOutput(error: NodeJS.ErrnoException): void {
  if (error.code !== "EPIPE") throw error;
}

main().catch((err: unknown) => {
  if (failureCapture) {
    failureCapture.fail(err, "Daemon failed to start");
    return;
  }
  // Routine output stays in daemon.log; service managers still need fatal diagnostics.
  process.stderr.write(`${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`);
  setTimeout(() => process.exit(1), 200);
});
