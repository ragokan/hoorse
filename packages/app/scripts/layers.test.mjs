// Which way the app's folders may import: core/ knows nothing of the screens, and ui/ knows nothing of features/.
// Tests and fixtures (dev/, testing/) are left out: they may reach anywhere.
//   node --test scripts/layers.test.mjs   (run from packages/app; scripts/test-scripts.sh and CI run it)
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { posix } from "node:path";
import { test } from "node:test";

const SRC = new URL("../src/", import.meta.url);
const FORBIDDEN = { core: ["features", "app", "ui"], ui: ["features"] };
/** Imports that were already there when the rule came. Delete a line when its import goes; add none. */
const KNOWN = new Set([
  "core/cache/preload-desktop-probe.tsx -> ../../ui",
  "core/hosts/app-state.ts -> ../../app/platform/form-factor",
  "core/hosts/offline-backoff.ts -> ../../app/platform/form-factor",
  "core/hosts/reduced-data.ts -> ../../app/platform/form-factor",
]);

/** The imports of `text` (the file at `path` under src/) that go the wrong way. */
export function wrongImports(path, text) {
  const forbidden = FORBIDDEN[path.split("/")[0]];
  if (!forbidden) return [];
  const specifiers = [...text.matchAll(/(?:\bfrom\s+|\bimport\s*\(\s*|^import\s+)["'](\.[^"']*)["']/gm)].map((match) => match[1]);
  return specifiers
    .filter((specifier) => forbidden.includes(posix.join(posix.dirname(path), specifier).split("/")[0]))
    .map((specifier) => `${path} -> ${specifier}`);
}

test("core/ imports no screen, and ui/ no feature", () => {
  const found = readdirSync(SRC, { recursive: true })
    .filter((path) => /\.tsx?$/.test(path) && !/\.test\.tsx?$|(^|\/)(dev|testing)\//.test(path))
    .flatMap((path) => wrongImports(path, readFileSync(new URL(path, SRC), "utf8")));
  assert.deepEqual(found.filter((line) => !KNOWN.has(line)), []);
});

test("the guard catches each way of importing", () => {
  const text = 'import { a } from "../../features/x";\nimport "../../app";\nconst b = await import("../../ui/text");\nimport { c } from "../model";';
  assert.deepEqual(wrongImports("core/hosts/x.ts", text), [
    "core/hosts/x.ts -> ../../features/x",
    "core/hosts/x.ts -> ../../app",
    "core/hosts/x.ts -> ../../ui/text",
  ]);
  assert.deepEqual(wrongImports("ui/controls/x.tsx", 'import { a } from "../../app";'), []);
});