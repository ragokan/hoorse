// Fails when a build or package lacks one of the app's bundled fonts or its licence (assets/fonts/SOURCES.md).
//   node scripts/check-bundled-fonts.mjs <nsh build out dir | .app | .apk>...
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

/** The bundled font assets present under `path` (a directory or an APK) and the ones missing. */
export function bundledFontsIn(path) {
  const entries = path.endsWith(".apk")
    ? execFileSync("unzip", ["-Z1", path], { encoding: "utf8" }).split("\n")
    : existsSync(path) && statSync(path).isDirectory()
      ? filesUnder(path)
      : [path.replaceAll("\\", "/")];
  const missing = BUNDLED_FONT_ASSETS.filter((name) => !entries.some((entry) => entry.endsWith(`assets/fonts/${name}`)));
  return { missing };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let failed = false;
  for (const path of process.argv.slice(2)) {
    if (!existsSync(path)) {
      console.error(`${path}: no such build or package`);
      failed = true;
      continue;
    }
    const { missing } = bundledFontsIn(path);
    if (missing.length) {
      console.error(`${path}: missing bundled fonts or licences: ${missing.join(", ")}`);
      failed = true;
    } else {
      console.log(`${path}: bundled fonts and licences present`);
    }
  }
  if (failed) process.exit(1);
}
