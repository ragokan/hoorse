import { API } from "typescript/async";
import {
  isArrayLiteralExpression,
  isCallExpression,
  isExportDeclaration,
  isExternalModuleReference,
  isIdentifier,
  isImportDeclaration,
  isImportEqualsDeclaration,
  isImportTypeNode,
  isLiteralTypeNode,
  isNamedImports,
  isPropertyAccessExpression,
  isStringLiteral,
  isStringLiteralLikeNode,
  SyntaxKind,
  type Node,
  type SourceFile,
} from "typescript/ast";

export {
  isArrayLiteralExpression,
  isCallExpression,
  isIdentifier,
  isImportDeclaration,
  isNamedImports,
  isPropertyAccessExpression,
  isStringLiteral,
  isStringLiteralLikeNode,
  type Node,
  type SourceFile,
};

/**
 * TypeScript 7's compiler is a native process, and its API parses in it: one process serves every file a
 * test reads, and ends with the callback.
 */
export async function parsing<T>(
  run: (parse: (fileName: string, text: string) => Promise<SourceFile>) => Promise<T>,
): Promise<T> {
  const api = new API({ cwd: process.cwd() });
  try {
    return await run(
      async (fileName, text) => (await api.createSourceFile(fileName, text)).sourceFile,
    );
  } finally {
    await api.close();
  }
}

/**
 * The module specifier of each static import, re-export, import type, `import x = require()`, `require()` call and
 * dynamic import in a file, or `undefined` where a call names none.
 */
export function moduleSpecifiers(file: SourceFile): (Node | undefined)[] {
  const found: (Node | undefined)[] = [];
  function visit(node: Node) {
    if (isImportDeclaration(node) || isExportDeclaration(node)) {
      if (node.moduleSpecifier) found.push(node.moduleSpecifier);
    } else if (isImportEqualsDeclaration(node) && isExternalModuleReference(node.moduleReference)) {
      found.push(node.moduleReference.expression);
    } else if (isImportTypeNode(node) && isLiteralTypeNode(node.argument)) {
      found.push(node.argument.literal);
    } else if (
      isCallExpression(node) &&
      (node.expression.kind === SyntaxKind.ImportKeyword ||
        (isIdentifier(node.expression) && node.expression.text === "require"))
    ) {
      found.push(node.arguments[0]);
    }
    node.forEachChild(visit);
  }
  visit(file);
  return found;
}

/** The module specifiers of a file that are string literals. */
export function literalModuleSpecifiers(file: SourceFile): string[] {
  return moduleSpecifiers(file).flatMap((node) =>
    node && isStringLiteralLikeNode(node) ? [node.text] : [],
  );
}
