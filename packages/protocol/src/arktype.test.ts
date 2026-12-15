import "@hoorse/protocol/arktype.config";
import { describe, expect, test } from "bun:test";
import { type } from "arktype";
import { codePointLength, IsoDateTimeWithOffset, JsonValue, orElse } from "./arktype.js";

const Theme = type("'light' | 'dark'");
const Tags = type("string[]");
const Settings = type({
  name: "string",
  "nick?": "string",
  count: "number = 3",
  theme: type("unknown").pipe(orElse(Theme, "light")).default("light"),
  tags: type("unknown")
    .pipe(orElse(Tags, []))
    .default(() => []),
});

describe("the shared configuration", () => {
  test("removes undeclared keys and accepts undefined at optional keys, as zod did", () => {
    expect(Settings({ name: "a", nick: undefined, extra: 1, theme: "dark" })).toEqual({
      name: "a",
      nick: undefined,
      count: 3,
      theme: "dark",
      tags: [],
    });
  });

  test("precompiles definitions that compose the helpers", () => {
    expect((Settings as object).constructor.name).toBe("Validator");
  });
});

describe("orElse", () => {
  test("replaces invalid and missing values with the fallback, as zod's .catch()", () => {
    expect(Settings({ name: "a", theme: 7, tags: "x" })).toEqual({
      name: "a",
      count: 3,
      theme: "light",
      tags: [],
    });
    expect(Settings({ name: "a", theme: undefined })).toMatchObject({ theme: "light" });
  });

  test("leaves the rest of the object to its own checks", () => {
    expect(Settings({ name: 1 }) instanceof type.errors).toBe(true);
  });
});

describe("JsonValue", () => {
  test("accepts what z.json() accepts", () => {
    for (const value of [{ a: [1, "x", null, { b: true }] }, [1, 2], "s", 1, false, null]) {
      expect(JsonValue(value)).toEqual(value);
    }
  });

  test("rejects what z.json() rejects", () => {
    for (const value of [
      undefined,
      { a: undefined },
      [undefined],
      Infinity,
      Number.NaN,
      { a: () => 1 },
      new Date(),
    ]) {
      expect(JsonValue(value) instanceof type.errors).toBe(true);
    }
  });
});

describe("IsoDateTimeWithOffset", () => {
  test("matches z.string().datetime({ offset: true })", () => {
    for (const value of [
      "2026-12-06T10:00:00Z",
      "2026-12-06T10:00:00.123+02:00",
      "2024-02-29T00:00:00-05:00",
    ]) {
      expect(IsoDateTimeWithOffset(value)).toBe(value);
    }
    for (const value of [
      "2026-02-30T10:00:00Z",
      "2026-12-06T10:00Z",
      "2026-12-06T10:00:00+0200",
      "2026-12-06T10:00:00",
    ]) {
      expect(IsoDateTimeWithOffset(value) instanceof type.errors).toBe(true);
    }
  });

  test("refuses with zod's words, alone and at a key", () => {
    expect(String(IsoDateTimeWithOffset("2026-02-30T10:00:00Z"))).toBe("Invalid ISO datetime");
    expect(String(type({ at: IsoDateTimeWithOffset })({ at: "soon" }))).toBe(
      "at: Invalid ISO datetime",
    );
  });
});

describe("codePointLength", () => {
  test("counts a surrogate pair once and a lone surrogate as itself, as zod 4.6", () => {
    expect(codePointLength("abc")).toBe(3);
    expect(codePointLength("a😀b")).toBe(3);
    expect(codePointLength("\uD800x")).toBe(2);
    expect(codePointLength("")).toBe(0);
  });
});
