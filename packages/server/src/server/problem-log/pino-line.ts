import type { ProblemInput } from "@hoorse/protocol/problem-log";
import { isRecord } from "@hoorse/protocol/guards";

// Pino's own keys, and the error, which becomes the message and stack instead of a field.
const NON_FIELD_KEYS = new Set(["level", "time", "pid", "hostname", "msg", "err", "error"]);
const SERIALIZED_ERROR_KEYS = new Set(["type", "message", "stack", "aggregateErrors"]);
const ERROR_LEVEL = 50;

interface SerializedError {
  summary: string;
  stack: string | null;
  fields: Record<string, unknown>;
}

export function problemFromPinoLine(line: string): ProblemInput | null {
  let record: unknown;
  try {
    record = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isRecord(record) || typeof record.level !== "number") return null;
  const error = readError(record.err) ?? readError(record.error);
  const fields: Record<string, unknown> = { ...error?.fields };
  for (const [key, value] of Object.entries(record)) {
    if (NON_FIELD_KEYS.has(key)) continue;
    fields[key] = isRecord(value) ? JSON.stringify(value) : value;
  }
  const msg = typeof record.msg === "string" ? record.msg : "";
  return {
    level: record.level >= ERROR_LEVEL ? "error" : "warn",
    source: "daemon",
    message: msg && error ? `${msg}: ${error.summary}` : msg || error?.summary || "",
    stack: error?.stack ?? null,
    fields,
    ...(typeof record.time === "number" ? { at: new Date(record.time) } : {}),
  };
}

// pino's err serializer appends causes as "caused by:" to both the message and the stack.
function readError(value: unknown): SerializedError | null {
  if (typeof value === "string") return { summary: value, stack: null, fields: {} };
  if (!isRecord(value)) return null;
  const message = typeof value.message === "string" ? value.message : "";
  const type = typeof value.type === "string" ? value.type : "Error";
  const fields: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(value)) {
    if (!SERIALIZED_ERROR_KEYS.has(key))
      fields[key] = isRecord(field) ? JSON.stringify(field) : field;
  }
  const sections = typeof value.stack === "string" ? [value.stack] : [];
  if (Array.isArray(value.aggregateErrors)) {
    value.aggregateErrors.forEach((inner: unknown, index, all) => {
      const text = isRecord(inner) && typeof inner.stack === "string" ? inner.stack : String(inner);
      sections.push(`Error ${index + 1} of ${all.length}: ${text}`);
    });
  }
  return {
    summary: type === "Error" ? message : `${type}: ${message}`,
    stack:
      sections.length > 0 ? sections.join("\n").replace(/\ncaused by: /g, "\nCaused by: ") : null,
    fields,
  };
}
