/** Rejects arrays. `isNonNullObject` accepts them. */
export { isRecord } from "hoorse-oc-plugin/record";

/** Accepts arrays. `isRecord` rejects them. */
export function isNonNullObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** `value[key]` for any object, arrays included; undefined for anything else. */
export function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined;
}
