import "@hoorse/protocol/arktype.config";
import { describe, expect, test } from "bun:test";
import { type } from "arktype";
import { codePointLength, JsonValue } from "./arktype.js";

const Settings = type({
  name: "string",
  "nick?": "string",
  count: "number = 3",
  extra: JsonValue,
});

describe("the shared configuration", () => {
  test("removes undeclared keys and accepts undefined at optional keys, as zod did", () => {
    expect(Settings({ name: "a", nick: undefined, extra: 1, undeclared: 1 })).toEqual({
      name: "a",
      nick: undefined,
      count: 3,
      extra: 1,
    });
  });

  test("precompiles definitions that compose the helpers", () => {
    // A precompiled definition is a standalone validator over a plain prototype (ArkType 3.0.11); arktype's own
    // Type, which the build would have to ship to parse this definition, is a BaseRoot.
    expect((Settings as object).constructor.name).toBe("Object");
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

describe("codePointLength", () => {
  test("counts a surrogate pair once and a lone surrogate as itself, as zod 4.6", () => {
    expect(codePointLength("abc")).toBe(3);
    expect(codePointLength("a😀b")).toBe(3);
    expect(codePointLength("\uD800x")).toBe(2);
    expect(codePointLength("")).toBe(0);
  });
});
