import { Error as ToolError } from "@opencode/plugin/promise/tool";
import type { JsonValue } from "@opencode/client";
import { isRecord } from "../shared/record.js";

export { isRecord };

/**
 * How a parent's prompt reaches a running child. `steer` is the default: anything but an explicit
 * `queue` steers, whatever the caller passed. This is the one reading of the tool's `delivery`.
 */
export function deliveryMode(value: unknown): "queue" | "steer" {
  return value === "queue" ? "queue" : "steer";
}

/**
 * Lenient reads of stored or wire data, which may be anything: the object itself, or `undefined`
 * for `record`, or no fields for `recordOrEmpty`. `object` is the strict reader for tool input and
 * throws.
 */
export function record(value: unknown): Record<string, unknown> | undefined {
  return isRecord(value) ? value : undefined;
}

export function recordOrEmpty(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

export function object(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new ToolError({ message: "Expected an object" });
  return Object.fromEntries(Object.entries(value));
}

export function string(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length === 0)
    throw new ToolError({ message: `Expected ${field}` });
  return value;
}

export function canonical(value: unknown): string {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  )
    return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const fields = object(value);
  return `{${Object.keys(fields)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonical(fields[key])}`)
    .join(",")}}`;
}

export function json(value: unknown): JsonValue {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  )
    return value;
  if (Array.isArray(value)) return value.map(json);
  return Object.fromEntries(
    Object.entries(object(value))
      .filter(([, entry]) => entry !== undefined)
      .map(([key, entry]) => [key, json(entry)]),
  );
}
