import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import manifest from "../package.json";

const root = join(import.meta.dir, "..");
// Entries other programs import by name (Hoorse's daemon and protocol). They load without the
// plugin: node builtins, ArkType's runtime and the SSE parser only, never @opencode/*, effect or
// cc-proxy.
const plugin = new Set([".", "./tui", "./package.json", "./src/*", "./test-utils/*"]);
const allowed = /^(?:node:|arktype(?:\/runtime)?$|eventsource-parser$)/;
const transpiler = new Bun.Transpiler({ loader: "ts" });

function imports(file: string, seen: Set<string>, bare: Set<string>) {
  if (seen.has(file)) return;
  seen.add(file);
  const code = readFileSync(file, "utf8");
  for (const { path, kind } of transpiler.scanImports(code)) {
    if (kind === "import-statement" && path.startsWith("#aot/"))
      imports(join(root, "aot", path.slice(5)), seen, bare);
    else if (path.startsWith(".")) {
      const target = join(dirname(file), path);
      const candidates = [target, target.replace(/\.js$/, ".ts"), `${target}.ts`, `${target}.js`];
      const found = candidates.find((candidate) => Bun.file(candidate).size > 0);
      if (!found) throw new Error(`${relative(root, file)}: cannot resolve ${path}`);
      imports(found, seen, bare);
    } else bare.add(path);
  }
}

test("named exports load without the plugin", () => {
  const named = Object.entries(manifest.exports).filter(([name]) => !plugin.has(name));
  expect(named.length).toBeGreaterThan(0);
  for (const [name, target] of named) {
    const bare = new Set<string>();
    imports(join(root, target), new Set(), bare);
    expect({ name, bare: [...bare].filter((path) => !allowed.test(path)) }).toEqual({
      name,
      bare: [],
    });
  }
});
