// Radius rules: the full pill utility is retired across packages/app/src (Trustme included).
//   node --test scripts/radius.test.mjs   (run from packages/app)
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

const SRC = new URL("../src/", import.meta.url);
const RETIRED = ["rounded", "full"].join("-");

function sourceFiles(dir = SRC) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const url = new URL(entry.name + (entry.isDirectory() ? "/" : ""), dir);
    if (entry.isDirectory()) out.push(...sourceFiles(url));
    else if (entry.isFile()) out.push(url);
  }
  return out;
}

test("no full-radius utility class remains in packages/app/src", () => {
  const hits = [];
  for (const file of sourceFiles()) {
    if (readFileSync(file, "utf8").includes(RETIRED)) hits.push(file.pathname.slice(SRC.pathname.length));
  }
  assert.deepEqual(hits, []);
});
