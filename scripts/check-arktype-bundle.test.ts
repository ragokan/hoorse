import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { compilerMarkersIn } from "./check-arktype-bundle";

// Every module an entry of the installed arktype loads, through its relative imports.
function closure(entry: string) {
  const seen = new Set<string>();
  const walk = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    const source = readFileSync(file, "utf8");
    for (const [, specifier] of source.matchAll(/(?:from|import)\s*["'](\.[^"']+)["']/g))
      walk(resolve(dirname(file), specifier!));
  };
  walk(entry);
  return [...seen].map((file) => readFileSync(file, "utf8")).join("\n");
}

const out = dirname(Bun.resolveSync("arktype/runtime", import.meta.dir));

test("arktype's own entry holds every marker", () => {
  expect(compilerMarkersIn(closure(resolve(out, "index.js")))).toHaveLength(3);
});

test("arktype/runtime, which precompiled validators load, holds none", () => {
  expect(compilerMarkersIn(closure(resolve(out, "runtime.js")))).toEqual([]);
});

test("a marker is found in bytes, as in Hermes bytecode or a compiled binary", () => {
  const bytes = new TextEncoder().encode(
    "\u0000\u0001A postfix element requires a variadic element\u0000",
  );
  expect(compilerMarkersIn(bytes)).toEqual(["A postfix element requires a variadic element"]);
});
