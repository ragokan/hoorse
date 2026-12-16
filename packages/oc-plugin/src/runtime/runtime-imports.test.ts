import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dir, "../..");

function resolveSource(from: string, specifier: string) {
  // Precompiled validators in aot/ are JavaScript; the plugin's own modules are TypeScript.
  const emitted = path.resolve(path.dirname(from), specifier);
  if (emitted.startsWith(path.join(root, "aot") + path.sep) && existsSync(emitted)) return emitted;
  const base = path.resolve(path.dirname(from), specifier.replace(/\.js$/, ""));
  for (const candidate of [base, `${base}.ts`, path.join(base, "index.ts")])
    if (candidate.endsWith(".ts") && existsSync(candidate)) return candidate;
  throw new Error(`Cannot resolve ${specifier} from ${from}`);
}

// A copied or installed plugin resolves only its `dependencies` and the modules OpenCode hands
// every plugin (`@opencode/plugin`, `effect`); a dev dependency imported at runtime loads in this
// checkout and nowhere else.
test("the plugin entry loads only its runtime dependencies", async () => {
  const manifest = (await Bun.file(path.join(root, "package.json")).json()) as {
    dependencies: Record<string, string>;
  };
  const allowed = new Set(Object.keys(manifest.dependencies));
  const transpiler = new Bun.Transpiler({ loader: "ts" });
  const visited = new Set<string>();
  const outside: string[] = [];
  const queue = [path.join(root, "src/index.ts")];
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (visited.has(file)) continue;
    visited.add(file);
    for (const { path: specifier } of transpiler.scanImports(await Bun.file(file).text())) {
      if (specifier.startsWith("#aot/"))
        queue.push(resolveSource(path.join(root, "package.json"), `./aot/${specifier.slice(5)}`));
      else if (specifier.startsWith(".")) queue.push(resolveSource(file, specifier));
      else if (!/^(node:|bun$|bun:)/.test(specifier)) {
        const parts = specifier.split("/");
        const name = specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0]!;
        if (!allowed.has(name)) outside.push(`${path.relative(root, file)}: ${specifier}`);
      }
    }
  }
  expect(visited.size).toBeGreaterThan(50);
  expect(outside).toEqual([]);
});
