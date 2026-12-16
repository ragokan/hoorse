#!/usr/bin/env node
// Builds Trustme's web shell: the NSH app with the Trustme manifest (scripts/channel.mjs trustme:
// hoorse-trustme condition, own name/id/icons/theme, web.base "/"), then adds the PWA/service-worker
// pieces and normalizes the manifest/theme colors for the Trustme daemon to serve from ~/.trustme/web/.
//
//   node trustme/web/build.mjs [--out DIR] [--app-dir DIR]
//
// Default output: packages/app/artifacts/web/trustme (replaced when it exists). Needs `nsh` (nightly
// ec27ee3) on PATH and the app's dependencies installed; on the build hosts run it through rb.sh.
// The daemon's static route (INTERFACES.md §5) serves index.html for app routes, so the site uses
// absolute / paths (web.base "/") and its manifest start_url/scope are "/".
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { acquireManifestLock } from "./manifest-lock.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "../..");
const DEFAULT_APP = join(REPO, "packages/app");

/** Trustme's web palette: the Ink background and the logo-blue accent (packages/app/src/trustme/index.ts). */
export const WEB_COLORS = { background: "#1b1c1e", accent: "#1a73e8" };

/** The one app marker every Trustme bundle holds (packages/app/scripts/check-release-bundle.mjs). */
export const TRUSTME_MARKER = "hoorse-trustme-build";

function fail(message) {
  throw new Error(`trustme/web/build: ${message}`);
}

function runNshPackage(appDir, out, env) {
  // Capture the output: nsh reports type-check findings as warnings on a fresh checkout without
  // .nsh types (CI runs nsh check separately); only a failed build prints its log.
  const result = spawnSync("nsh", ["package", "App.tsx", "--target", "web", "--out", out], {
    cwd: appDir,
    env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    // A first build on a host can print a lot (component downloads, type-check warnings); the default 1 MiB overflows.
    maxBuffer: 256 * 1024 * 1024,
  });
  if (result.error) fail(`could not run nsh: ${result.error.message}`);
  if (result.status !== 0) {
    if (result.stdout) process.stderr.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
    fail(`nsh package --target web exited ${result.status}`);
  }
  if (env.TRUSTME_WEB_VERBOSE === "1") {
    if (result.stdout) process.stdout.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
  }
}

function iconFor(manifest, size) {
  const icon = (manifest.icons ?? []).find(
    (entry) =>
      typeof entry?.src === "string" &&
      String(entry.sizes ?? "")
        .split(/\s+/)
        .includes(`${size}x${size}`),
  );
  if (!icon)
    fail(
      `the Trustme web manifest has no ${size}x${size} icon (check icon.web in scripts/channel.mjs)`,
    );
  return icon.src.startsWith("/") ? icon.src : `/${icon.src}`;
}

/** Applies the shell's manifest, index.html and service worker changes to a packaged site dir. */
export function finishSite(siteDir) {
  const manifestPath = join(siteDir, "manifest.webmanifest");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  if (manifest.name !== "Trustme" || manifest.id !== "com.ragokan.trustme.nsh") {
    fail(
      `unexpected web manifest identity ${JSON.stringify({ id: manifest.id, name: manifest.name })}`,
    );
  }
  const icon192 = iconFor(manifest, 192);
  const icon512 = iconFor(manifest, 512);
  manifest.start_url = "/";
  manifest.scope = "/";
  manifest.display = manifest.display || "standalone";
  manifest.background_color = WEB_COLORS.background;
  manifest.theme_color = WEB_COLORS.accent;
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

  const indexPath = join(siteDir, "index.html");
  const index = readFileSync(indexPath, "utf8");
  const pwaTag = '<script src="/trustme-pwa.js" defer></script>';
  let themed = index.replace(
    /(<meta name="theme-color" content=")#[0-9a-fA-F]{6}(")/,
    `$1${WEB_COLORS.accent}$2`,
  );
  if (themed === index) fail("index.html has no theme-color meta tag to set");
  if (!themed.includes(pwaTag)) {
    if (!themed.includes("</body>"))
      fail("index.html has no </body> to place the PWA bootstrap before");
    themed = themed.replace("</body>", `${pwaTag}\n</body>`);
  }
  writeFileSync(indexPath, themed);

  const scripts = readdirSync(siteDir).filter((name) => name.endsWith(".js"));
  if (!scripts.some((name) => /^app\.[0-9a-f]+\.js$/.test(name)))
    fail("the site has no app.<digest>.js bundle");
  // NSH splits the web bundle into chunks; the marker is in whichever one holds src/trustme/index.ts.
  if (!scripts.some((name) => readFileSync(join(siteDir, name), "utf8").includes(TRUSTME_MARKER))) {
    fail("the bundle lacks Trustme's marker: the hoorse-trustme condition did not apply");
  }

  const staticDir = join(HERE, "static");
  for (const name of readdirSync(staticDir)) {
    if (name === "sw.js") continue;
    const from = join(staticDir, name);
    if (!statSync(from).isFile()) continue;
    cpSync(from, join(siteDir, name));
  }
  const template = readFileSync(join(staticDir, "sw.js"), "utf8");
  const sw = template.replaceAll("__ICON_192__", icon192).replaceAll("__ICON_512__", icon512);
  if (sw.includes("__ICON_")) fail("the service worker still has an unresolved icon placeholder");
  writeFileSync(join(siteDir, "sw.js"), sw);
  return manifest;
}

function expandHome(path) {
  if (path === "~") return homedir();
  return path.startsWith("~/") ? join(homedir(), path.slice(2)) : path;
}

/**
 * Builds the site into `out` (default packages/app/artifacts/web/trustme), replacing it.
 * `options.appDir` is packages/app (a prepared copy may already hold the Trustme manifest when
 * `options.manifest === "ready"`). Returns the output path and the manifest it wrote.
 */
export async function buildTrustmeWeb(options = {}) {
  const appDir = resolve(options.appDir ?? DEFAULT_APP);
  const out = resolve(expandHome(options.out ?? join(appDir, "artifacts/web/trustme")));
  const env = options.env ?? process.env;
  const manifestPath = join(appDir, "nsh.json");
  const swap = options.manifest !== "ready";
  const stage = mkdtempSync(join(tmpdir(), "trustme-web-"));
  // The release-bundle check swaps the same folder's manifest for its own Trustme build in the gate.
  // Read the original only while holding the lock: the other build may hold the Trustme manifest now.
  const lock = swap ? await acquireManifestLock(appDir) : null;
  let restore = null;
  try {
    if (swap) {
      const original = readFileSync(manifestPath);
      const channel = await import(pathToFileURL(join(appDir, "scripts/channel.mjs")).href);
      const manifest = channel.channelManifest(JSON.parse(original.toString("utf8")), "trustme");
      writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
      restore = () => writeFileSync(manifestPath, original);
    }
    runNshPackage(appDir, stage, env);
    const dirs = readdirSync(stage).filter((name) => statSync(join(stage, name)).isDirectory());
    if (dirs.length !== 1)
      fail(`nsh package wrote ${dirs.length} directories into its output (${dirs.join(", ")})`);
    const built = join(stage, dirs[0]);
    if (!existsSync(join(built, "index.html"))) fail("nsh package wrote no index.html");
    const manifest = finishSite(built);
    rmSync(out, { recursive: true, force: true });
    mkdirSync(dirname(out), { recursive: true });
    cpSync(built, out, { recursive: true });
    return { out, manifest, files: readdirSync(out).sort() };
  } finally {
    restore?.();
    lock?.release();
    rmSync(stage, { recursive: true, force: true });
  }
}

function parseArgs(argv) {
  let out;
  let appDir;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--out" && i + 1 < argv.length) out = argv[++i];
    else if (arg === "--app-dir" && i + 1 < argv.length) appDir = argv[++i];
    else if (arg === "--help" || arg === "-h") {
      console.log("usage: node trustme/web/build.mjs [--out DIR] [--app-dir DIR]");
      process.exit(0);
    } else fail(`unknown argument ${arg}`);
  }
  return { out, appDir };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { out, appDir } = parseArgs(process.argv.slice(2));
    const result = await buildTrustmeWeb({ out, appDir });
    console.log(
      `Trustme web shell: ${result.out} (${result.files.length} files, manifest ${result.manifest.name} ${result.manifest.id})`,
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
