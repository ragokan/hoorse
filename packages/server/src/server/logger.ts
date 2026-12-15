import pino from "pino";
import { resolveDaemonVersion } from "./daemon-version.js";
import type { PersistedConfig } from "./persisted-config.js";

export type LogLevel = "trace" | "debug" | "info" | "warn" | "error" | "fatal";
export interface ResolvedLogConfig {
  console: {
    level: LogLevel;
  };
}

/** Receives every serialized line at warn level or above. */
export interface ProblemLineSink {
  recordLine(line: string): void;
}

interface CreateRootLoggerOptions {
  problemLog?: ProblemLineSink;
  /** Replaces the console stream, so a test can read what the daemon logs. */
  destination?: pino.DestinationStream;
}

const DEFAULT_CONSOLE_LEVEL: LogLevel = "info";
const REDACT_PATHS = [
  "authorization",
  "Authorization",
  "headers.authorization",
  "headers.Authorization",
  "req.headers.authorization",
  "req.headers.Authorization",
  '["sec-websocket-protocol"]',
  "Sec-WebSocket-Protocol",
  'headers["sec-websocket-protocol"]',
  "headers.Sec-WebSocket-Protocol",
  'req.headers["sec-websocket-protocol"]',
  "req.headers.Sec-WebSocket-Protocol",
];

export function resolveLogConfig(persistedConfig: PersistedConfig | undefined): ResolvedLogConfig {
  const persistedLog = persistedConfig?.log;
  return {
    console: {
      level: persistedLog?.console?.level ?? persistedLog?.level ?? DEFAULT_CONSOLE_LEVEL,
    },
  };
}

export function createRootLogger(
  persistedConfig: PersistedConfig | undefined,
  options?: CreateRootLoggerOptions,
): pino.Logger {
  const config = resolveLogConfig(persistedConfig);
  const stream = options?.destination ?? pino.destination({ dest: 1, sync: false });

  const level = config.console.level;
  const problemLog = options?.problemLog;
  // The problem log is a second destination for warn and above, so info lines never reach it.
  const destination = problemLog
    ? pino.multistream([
        { level, stream },
        { level: "warn", stream: { write: (line: string) => problemLog.recordLine(line) } },
      ])
    : stream;
  const logger = pino(
    {
      // Let each destination apply its threshold; retention always receives warn and above.
      level: problemLog && (level === "error" || level === "fatal") ? "warn" : level,
      redact: { paths: REDACT_PATHS, remove: true },
      // Many call sites log `{ error }`; without this its stack serializes as `{}`.
      serializers: { error: pino.stdSerializers.err },
    },
    destination,
  );

  return logger.child({ daemonVersion: resolveDaemonVersion() });
}
