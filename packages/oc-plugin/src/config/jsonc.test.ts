import { expect, spyOn, test } from "bun:test";
import { parse as upstreamParse, type ParseError } from "jsonc-parser";
import { parseConfig } from "./file";
import { parse } from "./jsonc";
import { ConfigError } from "./values";

const source =
  '{"__proto__":{"earlier":true},"__proto__":{"literal":true},"constructor":{"literal":"constructor"},"nested":[{"__proto__":false}]}';

test("upstream jsonc-parser still loses a literal __proto__ key", () => {
  expect(Object.hasOwn(upstreamParse(source), "__proto__")).toBe(false);
});

test("JSONC preserves literal reserved properties with ordinary object semantics", () => {
  const value = parse("// literal keys\n" + source);
  expect(Object.getPrototypeOf(value)).toBe(Object.prototype);
  expect(Object.getOwnPropertyDescriptor(value, "__proto__")).toEqual({
    value: { literal: true },
    enumerable: true,
    configurable: true,
    writable: true,
  });
  expect(value.constructor).toEqual({ literal: "constructor" });
  expect(Object.hasOwn(value.nested[0], "__proto__")).toBe(true);
  expect(value.nested[0].__proto__).toBe(false);
  expect(JSON.stringify(value)).toBe(JSON.stringify(JSON.parse(source)));
  expect(Object.hasOwn({}, "literal")).toBe(false);
});

test("JSONC matches jsonc-parser on comments, trailing commas and errors", () => {
  const text = '// c\n{"a":[1,{"b":null},"x",],/* d */"c":true,}';
  const ours: ParseError[] = [];
  const theirs: ParseError[] = [];
  expect(parse(text, ours, { allowTrailingComma: true })).toEqual(
    upstreamParse(text, theirs, { allowTrailingComma: true }),
  );
  expect(ours).toEqual(theirs);
  const broken = '{"a":1,,"b":}';
  const bad: ParseError[] = [];
  const upstreamBad: ParseError[] = [];
  upstreamParse(broken, upstreamBad);
  // Unlike jsonc-parser, text with an error has no partial value.
  expect(parse(broken, bad)).toBeUndefined();
  expect(bad).toEqual(upstreamBad);
  expect(bad.length).toBeGreaterThan(0);
  expect(parse("")).toBeUndefined();
  expect(parse("42")).toBe(42);
});

test("jsonc-parser stays the judge of validity where Bun.JSONC.parse is lenient", () => {
  for (const text of ['{"a":1} x', '{"a":1}{}', "{'a':1}", '{"a":0x10}', '{"a":"\\x41"}']) {
    const errors: ParseError[] = [];
    expect(Bun.JSONC.parse(text)).toBeDefined();
    expect(parse(text, errors)).toBeUndefined();
    expect(errors.length).toBeGreaterThan(0);
    expect(() => parseConfig(text)).toThrow(ConfigError);
  }
});

test("a Bun.JSONC.parse failure on text jsonc-parser accepted is reported as an error", () => {
  const spy = spyOn(Bun.JSONC, "parse").mockImplementation(() => {
    throw new SyntaxError("refused");
  });
  try {
    const errors: ParseError[] = [];
    expect(parse("{}", errors)).toBeUndefined();
    expect(errors).toHaveLength(1);
  } finally {
    spy.mockRestore();
  }
});
