// The bundled-font package check (scripts/check-bundled-fonts.mjs).
//   node --test scripts/check-bundled-fonts.test.mjs
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BUNDLED_FONT_ASSETS, bundledFontsIn } from "./check-bundled-fonts.mjs";

test("a build or package with every font and licence passes; a missing licence fails", () => {
  const root = mkdtempSync(join(tmpdir(), "hoorse-fonts-"));
  try {
    const fonts = join(root, "assets", "fonts");
    mkdirSync(fonts, { recursive: true });
    for (const name of BUNDLED_FONT_ASSETS) writeFileSync(join(fonts, name), "stub");
    assert.deepEqual(bundledFontsIn(root).missing, []);
    rmSync(join(fonts, "OFL-Inter.txt"));
    assert.deepEqual(bundledFontsIn(root).missing, ["OFL-Inter.txt"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
