import type pino from "pino";

type FailureLogger = Pick<pino.Logger, "fatal" | "warn">;

type ProcessFailureEvent = "uncaughtException" | "unhandledRejection" | "warning";

interface ProcessFailureTarget {
  on(event: ProcessFailureEvent, listener: (value: unknown) => void): unknown;
  off(event: ProcessFailureEvent, listener: (value: unknown) => void): unknown;
}

interface ProcessFailureOptions {
  logger: FailureLogger;
  /** Test seams. A real daemon exits the process and reads the real streams. */
  exit?: (code: number) => void;
  stderr?: (text: string) => void;
  target?: ProcessFailureTarget;
  /** How long the logger and stderr get to drain before the process ends. */
  graceMs?: number;
}

export interface ProcessFailureCapture {
  /**
   * Records an error that ends the process, then ends it. A daemon that cannot continue exits so
   * launchd restarts it with a clean state; continuing after an unknown fault is not safe.
   */
  fail(error: unknown, message: string): void;
  /** Marks an error the caller already logged at its own site, so it is not logged twice. */
  logged(error: unknown): void;
  dispose(): void;
}

const DEFAULT_GRACE_MS = 200;

// Pino's multistream output has no async flush acknowledgement, so a logger.flush callback can
// run before daemon.log drains. Keep this bounded grace and the direct stderr diagnostics before
// the hard exit.
//
// Install this before the daemon starts: the handlers must also see a failure thrown while the
// daemon is still opening its listener, which is when a missing file or a taken port surfaces.
export function installProcessFailureCapture(
  options: ProcessFailureOptions,
): ProcessFailureCapture {
  const { logger } = options;
  const target = options.target ?? process;
  const exit = options.exit ?? ((code: number) => process.exit(code));
  const stderr = options.stderr ?? ((text: string) => void process.stderr.write(text));
  const graceMs = options.graceMs ?? DEFAULT_GRACE_MS;
  const recorded = new WeakSet<object>();
  let exiting = false;

  function logged(error: unknown): void {
    if (typeof error === "object" && error !== null) recorded.add(error);
  }

  function fail(error: unknown, message: string): void {
    const alreadyLogged = typeof error === "object" && error !== null && recorded.has(error);
    if (!alreadyLogged) {
      try {
        // A fatal line makes the problem store write synchronously: the timer would never fire.
        logger.fatal({ err: error }, message);
      } catch {
        // The stderr line below is the record when the logger itself is what failed.
      }
    }
    // Routine stdout stays in daemon.log; service managers still need fatal diagnostics.
    stderr(`${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
    if (exiting) return;
    exiting = true;
    setTimeout(() => exit(1), graceMs);
  }

  function uncaughtException(error: unknown): void {
    fail(error, "Uncaught exception — daemon crashing");
  }
  function unhandledRejection(reason: unknown): void {
    fail(reason, "Unhandled promise rejection — daemon crashing");
  }
  // Node prints a runtime warning once to stderr and nothing else: an emitter leak, a deprecated
  // call, a rejection the strict policy turns into an exception. They do not end the process.
  function warning(value: unknown): void {
    const warned = value instanceof Error ? value : new Error(String(value));
    try {
      logger.warn(
        { name: warned.name, code: "code" in warned ? warned.code : undefined },
        `Node runtime warning: ${warned.message.slice(0, 300)}`,
      );
    } catch {
      // A warning is advisory; the runtime already wrote it to stderr.
    }
  }

  target.on("uncaughtException", uncaughtException);
  target.on("unhandledRejection", unhandledRejection);
  target.on("warning", warning);
  return {
    fail,
    logged,
    dispose() {
      target.off("uncaughtException", uncaughtException);
      target.off("unhandledRejection", unhandledRejection);
      target.off("warning", warning);
    },
  };
}
