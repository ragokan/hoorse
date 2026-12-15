// A Hoorse daemon never loads Trustme: nothing the daemon process or the CLI imports reaches trustme/.
import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const REPO = resolve(import.meta.dir, "..", "..");
const ENTRIES = [
  "packages/server/src/server/daemon-process.ts",
  "packages/server/src/server/exports.ts",
  "packages/cli/src/index.ts",
];
const transpilers = {
  ts: new Bun.Transpiler({ loader: "ts" }),
  tsx: new Bun.Transpiler({ loader: "tsx" }),
};

function resolveFile(from: string, specifier: string): string | undefined {
  let base: string | undefined;
  if (specifier.startsWith(".")) base = resolve(dirname(from), specifier);
  else {
    const scoped = /^@hoorse\/([a-z-]+)(?:\/(.+))?$/.exec(specifier);
    if (!scoped) return undefined;
    base = join(REPO, "packages", scoped[1]!, "src", scoped[2] ?? "index");
  }
  const stem = base.replace(/\.(m?js|ts|tsx)$/, "");
  for (const candidate of [base, `${stem}.ts`, `${stem}.tsx`, join(base, "index.ts")])
    if (existsSync(candidate) && candidate.match(/\.(ts|tsx)$/)) return candidate;
  return undefined;
}

test("the Hoorse daemon's and CLI's import graphs never reach trustme/", () => {
  const seen = new Set<string>();
  const queue = ENTRIES.map((entry) => join(REPO, entry));
  for (const entry of queue) expect(existsSync(entry)).toBe(true);
  while (queue.length) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const transpiler = file.endsWith(".tsx") ? transpilers.tsx : transpilers.ts;
    for (const { path } of transpiler.scanImports(readFileSync(file, "utf8"))) {
      const next = resolveFile(file, path);
      if (next && !seen.has(next)) queue.push(next);
    }
  }
  expect(seen.size).toBeGreaterThan(100);
  expect([...seen].filter((file) => file.startsWith(join(REPO, "trustme") + "/"))).toEqual([]);
});
