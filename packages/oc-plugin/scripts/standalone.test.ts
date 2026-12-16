import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import ts from "typescript";
import manifest from "../package.json";

// Hoorse depends on this package, never the reverse (AGENTS.md): OpenCode loads it on hosts and in
// instances without Hoorse. Every import must stay inside the package or name one of its own
// dependencies, and no manifest field may name a Hoorse package.
const root = resolve(import.meta.dir, "..");
const declared = new Set(
  [manifest.dependencies, manifest.devDependencies].flatMap((deps) => Object.keys(deps ?? {})),
);
const hoorse = (name: string) => /^@hoorse\/|^hoorse(\/|$)/.test(name);
/** OpenCode's TUI hands the plugin its own copy at runtime. */
const PROVIDED = new Set(["@opentui/solid"]);

function packageName(specifier: string) {
  const [scope, name] = specifier.split("/");
  return specifier.startsWith("@") ? `${scope}/${name}` : scope!;
}

function refusal(file: string, specifier: string) {
  if (/^(node|bun):/.test(specifier) || specifier === "bun" || specifier.startsWith("#aot/"))
    return undefined;
  if (specifier.startsWith(".")) {
    const target = relative(root, resolve(dirname(join(root, file)), specifier));
    return target.startsWith("..") || isAbsolute(target) ? "leaves the package" : undefined;
  }
  if (isAbsolute(specifier)) return "is an absolute path";
  const name = packageName(specifier);
  if (hoorse(name)) return "imports Hoorse";
  if (name === manifest.name || declared.has(name) || PROVIDED.has(name)) return undefined;
  if (builtinModules.includes(name)) return undefined;
  return "is not a declared dependency";
}

test("the plugin imports nothing outside itself and its declared dependencies", () => {
  const files = [
    ...new Bun.Glob("{src,test-utils,scripts}/**/*.{ts,tsx,js,mjs}").scanSync({ cwd: root }),
    ...new Bun.Glob("*.ts").scanSync({ cwd: root }),
  ];
  expect(files.length).toBeGreaterThan(100);
  const refused: string[] = [];
  for (const file of files) {
    // Imports, type imports, re-exports, require calls and dynamic imports; not strings that look like them.
    const { importedFiles } = ts.preProcessFile(readFileSync(join(root, file), "utf8"), true, true);
    for (const { fileName: specifier } of importedFiles) {
      const reason = refusal(file, specifier);
      if (reason) refused.push(`${file}: "${specifier}" ${reason}`);
    }
  }
  expect(refused).toEqual([]);
});

test("the manifest names no Hoorse package", () => {
  const fields = [
    manifest.dependencies,
    manifest.devDependencies,
    "peerDependencies" in manifest ? manifest.peerDependencies : undefined,
    "optionalDependencies" in manifest ? manifest.optionalDependencies : undefined,
  ];
  expect(fields.flatMap((deps) => Object.keys(deps ?? {})).filter(hoorse)).toEqual([]);
});
