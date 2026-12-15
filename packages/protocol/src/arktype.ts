// Shared ArkType definitions and helpers for every package (docs/protocol-validation.md). Each one
// stands for a zod API with no one-line ArkType equivalent, so every slice converts it alike.
import "@hoorse/protocol/arktype.config";
import { type } from "arktype";

/**
 * zod's `.catch(fallback)`, as a morph: `type("unknown").pipe(orElse(Schema, fallback))` returns
 * what `Schema` returns, or `fallback` for any input it rejects. At an object key, add
 * `.default(fallback)` (`.default(() => fallback)` for an object or array), so a missing key gets it
 * too, as zod's did. The same `fallback` instance is returned each time, as zod returned it.
 */
export const orElse =
  <T extends type.Any>(schema: T, fallback: T["infer"]) =>
  (data: unknown): T["infer"] => {
    const out: T["infer"] | type.errors = schema(data);
    return out instanceof type.errors ? fallback : out;
  };

const highSurrogate = /[\uD800-\uDBFF]/;

/**
 * zod 4.6's length for `z.string().min(n)`, `.max(n)` and `.length(n)`: code points, where
 * ArkType's string bounds count UTF-16 units.
 */
export const codePointLength = (value: string): number => {
  const units = value.length;
  if (!highSurrogate.test(value)) return units;
  let count = units;
  for (let index = 0; index < units - 1; index += 1) {
    if (
      (value.charCodeAt(index) & 0xfc00) === 0xd800 &&
      (value.charCodeAt(index + 1) & 0xfc00) === 0xdc00
    ) {
      count -= 1;
      index += 1;
    }
  }
  return count;
};

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

const isPlainObject = (value: object): boolean => {
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === null || prototype === Object.prototype;
};

const isJsonValue = (value: unknown): value is JsonValue =>
  value === null ||
  typeof value === "string" ||
  typeof value === "boolean" ||
  (typeof value === "number" && Number.isFinite(value)) ||
  (Array.isArray(value)
    ? value.every(isJsonValue)
    : typeof value === "object" && isPlainObject(value) && Object.values(value).every(isJsonValue));

/**
 * zod's `z.json()`: a string, a finite number, a boolean, null, or an array or plain object of
 * them. A narrow, since ArkType's `object.json` keyword can't be precompiled and a recursive scope
 * of arrays and objects is an indeterminate union. Returns its input, which zod copied.
 */
export const JsonValue = type("unknown").narrow(
  (value, ctx): value is JsonValue => isJsonValue(value) || ctx.mustBe("JSON"),
);

/**
 * zod 4.6's `z.string().datetime({ offset: true })`, with zod's own pattern: a calendar-valid date,
 * seconds, and `Z` or a `+hh:mm` offset. A refusal reads as zod's did, which people saw.
 */
export const IsoDateTimeWithOffset = type(
  /^(?:(?:\d\d[2468][048]|\d\d[13579][26]|\d\d0[48]|[02468][048]00|[13579][26]00)-02-29|\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\d|30)|(?:02)-(?:0[1-9]|1\d|2[0-8])))T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/,
).configure({ message: "Invalid ISO datetime" });
