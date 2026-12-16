#!/usr/bin/env node
// Adds the `hoorse-no-bundled-fonts` resolve condition to an nsh.json, in place: with it package.json's
// `#bundled-font-files` import resolves to src/ui/appearance/font-files-none.ts, so the build imports no font file and
// ships none (the iOS and Android apps draw the system font). scripts/package-mobile.sh runs it on its target's mirror.
//   node scripts/no-bundled-fonts.mjs <nsh.json>
//   node --test scripts/no-bundled-fonts.test.mjs
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const NO_BUNDLED_FONTS_CONDITION = "hoorse-no-bundled-fonts";

/** The manifest with the condition in `resolve.conditions` (once). */
export function withoutBundledFonts(manifest) {
  const conditions = manifest.resolve?.conditions ?? [];
  if (conditions.includes(NO_BUNDLED_FONTS_CONDITION)) return manifest;
  return { ...manifest, resolve: { ...manifest.resolve, conditions: [...conditions, NO_BUNDLED_FONTS_CONDITION] } };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const file = process.argv[2];
  if (!file) {
    console.error("usage: node scripts/no-bundled-fonts.mjs <nsh.json>");
    process.exit(2);
  }
  writeFileSync(file, JSON.stringify(withoutBundledFonts(JSON.parse(readFileSync(file, "utf8"))), null, 2) + "\n");
}
