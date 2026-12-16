// The bundled fonts ship in the macOS package only (assets/fonts/SOURCES.md); the iOS and Android packages hold none.
//   node scripts/check-bundled-fonts.mjs <nsh build out dir | .app | .apk>...         fails when a font or licence is missing
//   node scripts/check-bundled-fonts.mjs --none <nsh build out dir | .app | .apk>...  fails when any font or licence is there
// A build's `.nsh/out/assets/assets/fonts/` and every package's `assets/.../assets/fonts/` keep the asset paths.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** The font files and the OFL licences that must ship with them, by their file name. */
export const BUNDLED_FONT_ASSETS = [
  "Geist-Variable.woff2",
  "GeistMono-Variable.woff2",
  "Inter-Variable.woff2",
  "OFL-Geist.txt",
  "OFL-Inter.txt",
];

function filesUnder(root) {
  const found = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) found.push(full.replaceAll("\\", "/"));
    }
  };
  walk(root);
  return found;
}

/** The bundled font assets present under `path` (a directory or an APK) and the ones missing; `extra` is any other font file. */
export function bundledFontsIn(path) {
  const entries = path.endsWith(".apk")
    ? execFileSync("unzip", ["-Z1", path], { encoding: "utf8" }).split("\n")
    : existsSync(path) && statSync(path).isDirectory()
      ? filesUnder(path)
      : [path.replaceAll("\\", "/")];
  const has = (name) => entries.some((entry) => entry.endsWith(`assets/fonts/${name}`));
  const missing = BUNDLED_FONT_ASSETS.filter((name) => !has(name));
  const present = BUNDLED_FONT_ASSETS.filter(has);
  const extra = entries.filter((entry) => /\.(woff2?|ttf|otf)$/i.test(entry) && !BUNDLED_FONT_ASSETS.some((name) => entry.endsWith(`/${name}`)));
  return { missing, present, extra };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let failed = false;
  const none = process.argv[2] === "--none";
  for (const path of process.argv.slice(none ? 3 : 2)) {
    if (!existsSync(path)) {
      console.error(`${path}: no such build or package`);
      failed = true;
      continue;
    }
    const { missing, present, extra } = bundledFontsIn(path);
    if (none) {
      const found = [...present, ...extra];
      if (found.length) {
        console.error(`${path}: ships bundled fonts, which only the Mac bundles: ${found.join(", ")}`);
        failed = true;
      } else {
        console.log(`${path}: no bundled fonts or licences`);
      }
    } else if (missing.length) {
      console.error(`${path}: missing bundled fonts or licences: ${missing.join(", ")}`);
      failed = true;
    } else {
      console.log(`${path}: bundled fonts and licences present`);
    }
  }
  if (failed) process.exit(1);
}
