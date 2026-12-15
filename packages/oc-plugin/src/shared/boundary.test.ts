import { expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import ts from "typescript";

const shared = import.meta.dir;

/** Inspect static imports, re-exports, import types, require calls and dynamic imports. */
function violations(text: string, file: string): string[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const errors: string[] = [];
  function check(specifier: ts.Node | undefined) {
    if (!specifier || !ts.isStringLiteralLike(specifier)) {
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
  function visit(node: ts.Node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier) check(node.moduleSpecifier);
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference)
    ) {
      check(node.moduleReference.expression);
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      check(node.argument.literal);
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === "require"))
    ) {
      check(node.arguments[0]);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return errors;
}

test("shared production modules depend only on Bun, Node and other shared modules", () => {
  const files = readdirSync(shared).filter(
    (file) => file.endsWith(".ts") && !file.endsWith(".test.ts"),
  );
  expect(files.length).toBeGreaterThan(0);
  for (const file of files)
    expect({
      file,
      violations: violations(readFileSync(join(shared, file), "utf8"), file),
    }).toEqual({
      file,
      violations: [],
    });
});

test("the boundary detects package, plugin and non-literal imports", () => {
  expect(
    violations(
      `import "node:fs"; export { x } from "./local";
       import type { X } from "effect"; import "../runtime/service";
       const x = require("plugin"); const y = import(name);`,
      "example.ts",
    ),
  ).toEqual(["effect", "../runtime/service", "plugin", "non-literal module specifier"]);
});
