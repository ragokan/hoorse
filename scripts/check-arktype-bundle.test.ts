import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { compilerMarkersIn, effectModules } from "./check-arktype-bundle";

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

test("effect is found by its package path, in a metafile's inputs or a source map's sources", () => {
  expect(
    effectModules([
      "node_modules/effect/dist/Effect.js",
      "/Users/me/hoorse/node_modules/.bun/effect@4.1.0/node_modules/effect/dist/index.js",
      "../../node_modules/@effect/platform-node/dist/index.js",
    ]),
  ).toHaveLength(3);
});

test("other modules are not taken for effect", () => {
  expect(
    effectModules([
      "packages/server/src/effect-notes.ts",
      "node_modules/effect-ts-fake/index.js",
      "node_modules/@effect-like/pkg/index.js",
      "node_modules/arktype/out/runtime.js",
      "packages/oc-plugin/src/effect/index.ts",
    ]),
  ).toEqual([]);
});
