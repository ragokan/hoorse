// The mobile packages' no-fonts condition (scripts/no-bundled-fonts.mjs).
//   node --test scripts/no-bundled-fonts.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { NO_BUNDLED_FONTS_CONDITION, withoutBundledFonts } from "./no-bundled-fonts.mjs";

test("the condition is added once, after the conditions nsh.json already has", () => {
  const base = { name: "Hoorse", resolve: { conditions: ["browser", "hoorse-nsh-aot"], alias: { a: "b" } } };
  const once = withoutBundledFonts(base);
  assert.deepEqual(once.resolve.conditions, ["browser", "hoorse-nsh-aot", NO_BUNDLED_FONTS_CONDITION]);
  assert.deepEqual(once.resolve.alias, { a: "b" });
  assert.deepEqual(withoutBundledFonts(once), once);
  assert.deepEqual(base.resolve.conditions, ["browser", "hoorse-nsh-aot"]);
  assert.deepEqual(withoutBundledFonts({ name: "x" }).resolve.conditions, [NO_BUNDLED_FONTS_CONDITION]);
});

test("package.json resolves #bundled-font-files to the empty module under the condition, and to the fonts by default", () => {
  const imports = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).imports["#bundled-font-files"];
  assert.deepEqual(Object.keys(imports), [NO_BUNDLED_FONTS_CONDITION, "default"]);
  assert.equal(imports[NO_BUNDLED_FONTS_CONDITION], "./src/ui/appearance/font-files-none.ts");
  assert.equal(imports.default, "./src/ui/appearance/font-files.ts");
});
