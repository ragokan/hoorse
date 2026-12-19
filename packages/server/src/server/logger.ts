import os from "node:os";
import { resolveDaemonVersion } from "./daemon-version.js";
import type { PersistedConfig } from "./persisted-config.js";

export type LogLevel = "trace" | "debug" | "info" | "warn" | "error" | "fatal";
export type LoggerLevel = LogLevel | "silent";

export interface ResolvedLogConfig {
  console: {
    level: LogLevel;
  };
}

/** Receives every serialized line at warn level or above. */
export interface ProblemLineSink {
  recordLine(line: string): void;
}

export interface LogDestination {
  write(line: string): void;
  flush?(callback?: () => void): void;
}

export interface LogMethod {
  (message: string): void;
  (fields: object, message?: string): void;
}

export interface Logger {
  trace: LogMethod;
  debug: LogMethod;
  info: LogMethod;
  warn: LogMethod;
  error: LogMethod;
  fatal: LogMethod;
  child(bindings: Record<string, unknown>): Logger;
  isLevelEnabled(level: string): boolean;
  flush(callback?: () => void): void;
  readonly level: LoggerLevel;
}

interface LoggerOptions {
  level?: LoggerLevel;
}

interface CreateRootLoggerOptions {
  problemLog?: ProblemLineSink;
  /** Replaces the console stream, so a test can read what the daemon logs. */
  destination?: LogDestination;
}

const DEFAULT_CONSOLE_LEVEL: LogLevel = "info";

const LEVEL_VALUES: Readonly<Record<LogLevel, number>> = {
  trace: 10,
  debug: 20,
  info: 30,
  warn: 40,
  error: 50,
  fatal: 60,
};

// Pino's own keys, and the error, which becomes the message and stack instead of a field.
const REDACTED_HEADER_KEYS = new Set([
  "authorization",
  "Authorization",
  "sec-websocket-protocol",
  "Sec-WebSocket-Protocol",
]);
const REDACTED_TOP_LEVEL_KEYS = new Set([
  "authorization",
  "Authorization",
  "sec-websocket-protocol",
  "Sec-WebSocket-Protocol",
]);

const PID = process.pid;
const HOSTNAME = os.hostname();

export function resolveLogConfig(persistedConfig: PersistedConfig | undefined): ResolvedLogConfig {
  const persistedLog = persistedConfig?.log;
  return {
    console: {
      level: persistedLog?.console?.level ?? persistedLog?.level ?? DEFAULT_CONSOLE_LEVEL,
    },
  };
}

function levelValue(name: LoggerLevel): number {
  return name === "silent" ? Number.POSITIVE_INFINITY : LEVEL_VALUES[name];
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function omitHeaderKeys(headers: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (REDACTED_HEADER_KEYS.has(key)) continue;
    result[key] = value;
  }
  return result;
}

function redactValue(key: string, value: unknown): unknown {
  if (key === "headers" && isPlainRecord(value)) return omitHeaderKeys(value);
  if (key === "req" && isPlainRecord(value)) {
    const { headers } = value;
    if (headers === undefined) return value;
    return {
      ...value,
      ...(isPlainRecord(headers) ? { headers: omitHeaderKeys(headers) } : {}),
    };
  }
  return value;
}

interface ErrorLike {
  message: string;
  stack?: string;
  cause?: unknown;
  errors?: unknown;
  name?: string;
  constructor?: unknown;
  [key: string]: unknown;
}

function isErrorLike(value: unknown): value is ErrorLike {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { message?: unknown }).message === "string"
  );
}

function errorCause(error: ErrorLike): ErrorLike | undefined {
  const cause = error.cause;
  if (typeof cause === "function") {
    let result: unknown;
    try {
      result = cause();
    } catch {
      // A throwing cause getter is skipped, as pino does.
      return undefined;
    }
    return isErrorLike(result) ? result : undefined;
  }
  return isErrorLike(cause) ? cause : undefined;
}

function stackWithCauses(error: ErrorLike, seen: Set<object>): string {
  if (!isErrorLike(error)) return "";
  const stack = typeof error.stack === "string" ? error.stack : "";
  if (seen.has(error)) return stack + "\ncauses have become circular...";
  const cause = errorCause(error);
  if (!cause) return stack;
  seen.add(error);
  return stack + "\ncaused by: " + stackWithCauses(cause, seen);
}

function messageWithCauses(error: ErrorLike, seen: Set<object>, skip: boolean): string {
  if (!isErrorLike(error)) return "";
  const message = skip ? "" : error.message || "";
  if (seen.has(error)) return message + ": ...";
  const cause = errorCause(error);
  if (!cause) return message;
  seen.add(error);
  const skipCauseSeparator = typeof error.cause === "function";
  return (
    message + (skipCauseSeparator ? "" : ": ") + messageWithCauses(cause, seen, skipCauseSeparator)
  );
}

function serializeError(error: unknown, ancestors: Set<object> = new Set()): unknown {
  if (!isErrorLike(error)) return error;
  ancestors.add(error);
  const constructor = error.constructor;
  const type =
    typeof constructor === "function" && constructor.name
      ? constructor.name
      : (error.name ?? "Error");
  const serialized: Record<string, unknown> = {
    type,
    message: messageWithCauses(error, new Set(), false),
    stack: stackWithCauses(error, new Set()),
  };
  if (Array.isArray(error.errors)) {
    serialized.aggregateErrors = error.errors.map((inner) => serializeError(inner, ancestors));
  }
  for (const key in error) {
    if (serialized[key] !== undefined) continue;
    const value = error[key];
    if (isErrorLike(value)) {
      if (key !== "cause" && !ancestors.has(value)) {
        serialized[key] = serializeError(value, ancestors);
      }
    } else {
      serialized[key] = value;
    }
  }
  ancestors.delete(error);
  return serialized;
}

function stringifyRecord(record: Record<string, unknown>): string {
  try {
    const line = JSON.stringify(record);
    if (line !== undefined) return line;
  } catch {
    // Fall through to the safe encoder for BigInt and circular values.
  }
  const seen = new WeakSet<object>();
  try {
    return JSON.stringify(record, (_key, value: unknown) => {
      if (typeof value === "bigint") return Number(value);
      if (typeof value === "object" && value !== null) {
        if (seen.has(value)) return "[Circular]";
        seen.add(value);
      }
      return value;
    });
  } catch {
    return JSON.stringify({ level: record.level, time: record.time, msg: record.msg });
  }
}

interface Output {
  level: number;
  destination: LogDestination;
}

interface LoggerState {
  outputs: Output[];
  threshold: number;
  levelName: LoggerLevel;
  bindings: Record<string, unknown>;
}

type LogInput = string | object;

function createLoggerFromState(state: LoggerState): Logger {
  function emit(level: LogLevel, first: LogInput, second?: unknown): void {
    const levelNumber = LEVEL_VALUES[level];
    if (levelNumber < state.threshold) return;

    let fields: object | undefined;
    let message: unknown;
    if (typeof first === "string") {
      message = first;
    } else if (first instanceof Error) {
      fields = { err: first };
      message = second ?? first.message;
    } else {
      fields = first;
      message = second;
      if (message === undefined) {
        const errorValue: unknown = Reflect.get(first, "err");
        if (
          Reflect.get(first, "msg") === undefined &&
          typeof errorValue === "object" &&
          errorValue !== null &&
          "message" in errorValue &&
          typeof errorValue.message === "string"
        ) {
          message = errorValue.message;
        }
      }
    }

    const record: Record<string, unknown> = {
      level: levelNumber,
      time: Date.now(),
      pid: PID,
      hostname: HOSTNAME,
    };
    appendFields(record, state.bindings);
    if (fields !== undefined) appendFields(record, fields);
    if (message !== undefined && typeof message !== "function") record.msg = message;

    const line = stringifyRecord(record) + "\n";
    for (const output of state.outputs) {
      if (levelNumber >= output.level) output.destination.write(line);
    }
  }

  function appendFields(record: Record<string, unknown>, fields: object): void {
    for (const [key, rawValue] of Object.entries(fields)) {
      if (REDACTED_TOP_LEVEL_KEYS.has(key)) continue;
      let value = redactValue(key, rawValue);
      if (key === "err" || key === "error") value = serializeError(value);
      if (value === undefined || typeof value === "function") continue;
      record[key] = value;
    }
  }

  function log(level: LogLevel): LogMethod {
    return (first: LogInput, second?: unknown) => emit(level, first, second);
  }

  const logger: Logger = {
    trace: log("trace"),
    debug: log("debug"),
    info: log("info"),
    warn: log("warn"),
    error: log("error"),
    fatal: log("fatal"),
    child(bindings: Record<string, unknown>): Logger {
      return createLoggerFromState({
        ...state,
        bindings: { ...state.bindings, ...bindings },
      });
    },
    isLevelEnabled(level: string): boolean {
      if (level === "silent") return false;
      const values: Readonly<Record<string, number | undefined>> = LEVEL_VALUES;
      const value = values[level];
      return value !== undefined && value >= state.threshold;
    },
    flush(callback?: () => void): void {
      const flushers = state.outputs.filter(
        (output): output is Output & { destination: Required<LogDestination> } =>
          typeof output.destination.flush === "function",
      );
      if (flushers.length === 0) {
        callback?.();
        return;
      }
      let remaining = flushers.length;
      for (const { destination } of flushers) {
        destination.flush(() => {
          remaining -= 1;
          if (remaining === 0) callback?.();
        });
      }
    },
    get level(): LoggerLevel {
      return state.levelName;
    },
  };
  return logger;
}

function stdoutDestination(): LogDestination {
  return {
    write(line: string) {
      process.stdout.write(line);
    },
  };
}

/** Builds a logger with the daemon's JSON line format, redaction and error serialization. */
export function createLogger(options: LoggerOptions = {}, destination?: LogDestination): Logger {
  const levelName: LoggerLevel = options.level ?? "info";
  const threshold = levelValue(levelName);
  const outputLevel = threshold;
  const destinationStream = destination ?? stdoutDestination();
  return createLoggerFromState({
    outputs: [{ level: outputLevel, destination: destinationStream }],
    threshold,
    levelName,
    bindings: {},
  });
}

export function createRootLogger(
  persistedConfig: PersistedConfig | undefined,
  options?: CreateRootLoggerOptions,
): Logger {
  const config = resolveLogConfig(persistedConfig);
  const consoleDestination = options?.destination ?? stdoutDestination();
  const levelName = config.console.level;
  const consoleLevel = LEVEL_VALUES[levelName];
  const problemLog = options?.problemLog;
  const outputs: Output[] = [{ level: consoleLevel, destination: consoleDestination }];
  // The problem log is a second destination for warn and above, so info lines never reach it.
  if (problemLog) {
    outputs.push({
      level: LEVEL_VALUES.warn,
      destination: { write: (line: string) => problemLog.recordLine(line) },
    });
  }
  const threshold = Math.min(...outputs.map((output) => output.level));
  return createLoggerFromState({
    outputs,
    threshold,
    levelName,
    bindings: {},
  }).child({ daemonVersion: resolveDaemonVersion() });
}
