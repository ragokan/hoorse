// Fails when a shipped bundle holds ArkType's parser or schema compiler, which only a Type built at
// runtime needs (docs/protocol-validation.md#bundle-guard). Precompiled validators load
// arktype/runtime, which holds neither, so a validator in such a bundle can't compile at runtime.
//
// It also holds the rule that the daemon and the app never bundle `effect` (effectModules below).
//
//   bun scripts/check-arktype-bundle.ts <file or directory>...
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

/**
 * Message text only arktype's parser and schema compiler hold. Minifiers keep string and template
 * text, and Hermes bytecode keeps it in its string table, so each survives a release build.
 * check-arktype-bundle.test.ts checks these against the installed arktype.
 */
const ARKTYPE_COMPILER_MARKERS = [
  // The string-definition parser.
  "Left bounds are only valid when paired with right bounds",
  "Missing expected ']'",
  // @ark/schema's node compiler.
  "A postfix element requires a variadic element",
] as const;

const BUNDLED = /\.(?:[cm]?js|hbc|bundle)$/;

export function compilerMarkersIn(content: string | Uint8Array): string[] {
  const text = typeof content === "string" ? content : Buffer.from(content).toString("latin1");
  return ARKTYPE_COMPILER_MARKERS.filter((marker) => text.includes(marker));
}

/**
 * The modules of `effect` among a build's inputs (a metafile's, or a source map's sources). Only
 * the OpenCode plugin uses it, and OpenCode provides that copy. Loaded anywhere else it costs
 * about 44 ms and 27 MB at import, which the daemon (13 MB footprint) and the app never pay today.
 */
export function effectModules(modules: Iterable<string>): string[] {
  return [...modules].filter((module) =>
    /(?:^|\/)node_modules\/(?:effect|@effect\/[^/]+)\//.test(module),
  );
}

function files(path: string, named: boolean): string[] {
  if (statSync(path).isDirectory()) {
    return readdirSync(path).flatMap((entry) => files(join(path, entry), false));
  }
  // A file named on the command line is scanned whatever it is, like a compiled binary.
  return named || BUNDLED.test(path) ? [path] : [];
}

export function checkBundles(paths: readonly string[]) {
  const scanned = paths.flatMap((path) => files(path, true));
  const found = scanned.flatMap((file) => {
    const markers = compilerMarkersIn(readFileSync(file));
    return markers.length ? [{ file, markers }] : [];
  });
  return { scanned: scanned.length, found };
}

if (import.meta.main) {
  const paths = process.argv.slice(2);
  if (!paths.length) {
    console.error("usage: bun scripts/check-arktype-bundle.ts <file or directory>...");
    process.exit(2);
  }
  const { scanned, found } = checkBundles(paths);
  if (!scanned) {
    console.error(`No bundle under ${paths.join(", ")}`);
    process.exit(1);
  }
  for (const { file, markers } of found) {
    console.error(`${file} holds ArkType's parser or compiler: ${markers.join("; ")}`);
  }
  if (found.length) {
    console.error(
      "A module loads arktype instead of arktype/runtime, so the build did not precompile it.",
    );
    process.exit(1);
  }
  console.log(`ArkType: ${scanned} files hold validators only`);
}
