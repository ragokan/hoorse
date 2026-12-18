import { expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import {
  isStringLiteralLikeNode,
  moduleSpecifiers,
  parsing,
  type Node,
} from "../../test-utils/typescript-ast";

const shared = import.meta.dir;

/** Inspect static imports, re-exports, import types, require calls and dynamic imports. */
async function violations(text: string, file: string): Promise<string[]> {
  const source = await parsing((parse) => parse(file, text));
  const errors: string[] = [];
  function check(specifier: Node | undefined) {
    if (!specifier || !isStringLiteralLikeNode(specifier)) {
      errors.push("non-literal module specifier");
      return;
    }
    const name = specifier.text;
    if (name.startsWith("node:") || name.startsWith("bun:")) return;
    if (name.startsWith("./") || name.startsWith("../")) {
      const target = relative(shared, resolve(shared, name));
      if (!isAbsolute(target) && target !== ".." && !target.startsWith("../")) return;
    }
    errors.push(name);
  }
  for (const specifier of moduleSpecifiers(source)) check(specifier);
  return errors;
}

test("shared production modules depend only on Bun, Node and other shared modules", async () => {
  const files = readdirSync(shared).filter(
    (file) => file.endsWith(".ts") && !file.endsWith(".test.ts"),
  );
  expect(files.length).toBeGreaterThan(0);
  for (const file of files)
    expect({
      file,
      violations: await violations(readFileSync(join(shared, file), "utf8"), file),
    }).toEqual({
      file,
      violations: [],
    });
});

test("the boundary detects package, plugin and non-literal imports", async () => {
  expect(
    await violations(
      `import "node:fs"; export { x } from "./local";
       import type { X } from "effect"; import "../runtime/service";
       const x = require("plugin"); const y = import(name);
       type Z = import("typed").Z;`,
      "example.ts",
    ),
  ).toEqual(["effect", "../runtime/service", "plugin", "non-literal module specifier", "typed"]);
});
