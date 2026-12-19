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
import { createHash } from "node:crypto";
import { homedir, tmpdir } from "node:os";
import { dirname, join, posix, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { withTrustmeApp } from "./trustme-app.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "../..");
const DEFAULT_APP = join(REPO, "packages/app");

/**
 * Trustme Dark's colours (packages/app/trustme-theme.json): the page's background, which the browser's bars (the status and
 * navigation bars, the tab strip) take as `theme-color` too, and the accent for notifications. The app repaints the bars
 * when a person chooses Trustme Light (src/trustme/web/page-color.tsx).
 */
export const WEB_COLORS = themeColors(join(DEFAULT_APP, "trustme-theme.json"));

/** The install icons (scripts/channel-icons.mjs): icon-<size>.png and maskable-<size>.png. */
const WEB_ICONS = join(DEFAULT_APP, "assets/images/trustme/web");
/** The apple-touch-icon sizes: iPhone (180, the default), iPad Pro (167), iPad (152), older iPhones (120). */
const APPLE_ICON_SIZES = [180, 167, 152, 120];
const DESCRIPTION = "Your agents, in one place.";

function themeColors(path) {
  const theme = JSON.parse(readFileSync(path, "utf8"))?.cssVars?.theme ?? {};
  const colors = {
    background: theme.background,
    foreground: theme.foreground,
    accent: theme.accent,
  };
  for (const [key, value] of Object.entries(colors)) {
    if (typeof value !== "string" || !/^#[0-9a-f]{6}$/i.test(value))
      throw new Error(`trustme/web/build: ${path} has no ${key} colour`);
  }
  return colors;
}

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
      entry.purpose !== "maskable" &&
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

/**
 * What the player of NSH's web target (packages it as `linked`) loads from the `browser.<hash>/` folder: the first two as
 * modules of the page, the others in the app's own realm (an iframe it creates once the wasm has arrived).
 */
const BRIDGE_MODULES = ["runtime.js", "page.js", "realm.js", "loader.js"];
const BRIDGE_SCRIPTS = ["bootstrap.js"];
const NSH_APP = /<script type="application\/json" id="nsh-app">([\s\S]*?)<\/script>/;

/** The site paths a chunk or module imports statically (`from"./x.js"`, `import"./x.js"`), resolved against its own path. */
function staticImports(siteDir, path) {
  const code = readFileSync(join(siteDir, path), "utf8");
  const found = [];
  for (const match of code.matchAll(/(?:from|import)\s*"(\.{1,2}\/[^"]+)"/g)) {
    found.push(posix.join(posix.dirname(path), match[1]));
  }
  return found;
}

/**
 * `<link>` hints for the files the packaged page asks for one dependency level at a time (the player's modules after the
 * wasm arrives, then the app's chunks, which import each other): with them the browser fetches the lot at once, while the
 * wasm downloads. Chunks the first screen never imports cost their bytes only; a modulepreload doesn't run them. Returns ""
 * for a page without the packager's `#nsh-app` data.
 */
export function startupHints(siteDir, index) {
  const data = NSH_APP.exec(index);
  if (!data) return "";
  const app = JSON.parse(data[1]);
  const chunks = Object.values(app.chunks ?? {});
  if (chunks.length === 0) fail("the packaged page lists no chunks to preload");
  const modules = new Set();
  const queue = chunks.map((url) => url.replace(/^\//, ""));
  while (queue.length) {
    const path = queue.pop();
    if (modules.has(path)) continue;
    modules.add(path);
    queue.push(...staticImports(siteDir, path));
  }
  // The page asks for its entry itself (nsh-prefetch.js), and the runtime has a modulepreload of its own.
  for (const url of [app.code, app.runtime]) if (url) modules.delete(url.replace(/^\//, ""));
  const bridge = readdirSync(siteDir).find((name) => /^browser\.[0-9a-f]{10}$/.test(name));
  const links = [];
  if (bridge) {
    for (const name of BRIDGE_MODULES) {
      if (!existsSync(join(siteDir, bridge, name)))
        fail(`the player's ${name} is not in ${bridge}`);
      links.push(`<link rel="modulepreload" href="/${bridge}/${name}">`);
    }
    for (const name of BRIDGE_SCRIPTS) {
      if (!existsSync(join(siteDir, bridge, name)))
        fail(`the player's ${name} is not in ${bridge}`);
      links.push(`<link rel="preload" as="script" crossorigin href="/${bridge}/${name}">`);
    }
  }
  // Code-unit order, as sort() without a compare function gives.
  for (const path of [...modules].sort((a, b) => Number(a > b) - Number(a < b)))
    links.push(`<link rel="modulepreload" href="/${path}">`);
  return links.join("\n");
}

/** Copies a static script into the site under a name that holds its digest: it is never revalidated (the daemon's cache rule). */
/**
 * Copies the install icons into icons/ under their digests (immutable, as NSH's own) and returns the manifest's icon list
 * and the apple-touch-icon links. Every size is "any"; the maskable ones keep the mark inside the circle a mask keeps.
 */
function addInstallIcons(siteDir) {
  mkdirSync(join(siteDir, "icons"), { recursive: true });
  const icons = [];
  const bySize = new Map();
  const names = readdirSync(WEB_ICONS)
    .map((name) => /^(icon|maskable)-(\d+)\.png$/.exec(name))
    .filter(Boolean)
    .sort((a, b) => a[1].localeCompare(b[1]) || Number(a[2]) - Number(b[2]));
  for (const [name, kind, size] of names) {
    const bytes = readFileSync(join(WEB_ICONS, name));
    const digest = createHash("sha256").update(bytes).digest("hex").slice(0, 10);
    const src = `/icons/${kind}-${size}.${digest}.png`;
    writeFileSync(join(siteDir, src), bytes);
    const purpose = kind === "maskable" ? "maskable" : "any";
    icons.push({ src, sizes: `${size}x${size}`, type: "image/png", purpose });
    if (purpose === "any") bySize.set(Number(size), src);
  }
  for (const size of [192, 512, ...APPLE_ICON_SIZES])
    if (!bySize.has(size))
      fail(`${WEB_ICONS} has no icon-${size}.png (run scripts/channel-icons.mjs trustme)`);
  if (!icons.some((icon) => icon.purpose === "maskable")) fail(`${WEB_ICONS} has no maskable icon`);
  const apple = APPLE_ICON_SIZES.map((size, index) =>
    index === 0
      ? `<link rel="apple-touch-icon" href="${bySize.get(size)}">`
      : `<link rel="apple-touch-icon" sizes="${size}x${size}" href="${bySize.get(size)}">`,
  );
  return { icons, apple: apple.join("\n") };
}

/**
 * The page's install tags: the manifest asked for with credentials, so the Access cookie goes with it (a manifest is
 * fetched without cookies otherwise, even from its own origin, and Access answers that with its sign-in page), the
 * iPhone and iPad icons and the home screen app's name and status bar.
 */
function installTags(index, apple) {
  const manifestLink = /<link rel="manifest" href="\/manifest\.webmanifest">/;
  if (!manifestLink.test(index))
    fail("index.html has no manifest link to ask for with credentials");
  const appleLinks = /<link rel="apple-touch-icon"[^>]*>(?:\n<link rel="apple-touch-icon"[^>]*>)*/;
  if (!appleLinks.test(index)) fail("index.html has no apple-touch-icon to replace");
  const tags = [
    '<link rel="manifest" href="/manifest.webmanifest" crossorigin="use-credentials">',
    '<meta name="application-name" content="Trustme">',
    '<meta name="mobile-web-app-capable" content="yes">',
    '<meta name="apple-mobile-web-app-capable" content="yes">',
    '<meta name="apple-mobile-web-app-title" content="Trustme">',
    '<meta name="apple-mobile-web-app-status-bar-style" content="black">',
  ].join("\n");
  return index.replace(manifestLink, tags).replace(appleLinks, apple);
}

function addHashedScript(siteDir, from, name) {
  const bytes = readFileSync(from);
  const digest = createHash("sha256").update(bytes).digest("hex").slice(0, 10);
  const file = `${name}.${digest}.js`;
  writeFileSync(join(siteDir, file), bytes);
  return `/${file}`;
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
  const install = addInstallIcons(siteDir);
  manifest.icons = install.icons;
  const icon192 = iconFor(manifest, 192);
  const icon512 = iconFor(manifest, 512);
  manifest.description = DESCRIPTION;
  manifest.start_url = "/";
  manifest.scope = "/";
  manifest.display = "standalone";
  manifest.background_color = WEB_COLORS.background;
  manifest.theme_color = WEB_COLORS.background;
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

  const indexPath = join(siteDir, "index.html");
  const index = readFileSync(indexPath, "utf8");
  const pwaTag = '<script src="/trustme-pwa.js" defer></script>';
  const early = addHashedScript(siteDir, join(HERE, "static", "trustme-early.js"), "trustme-early");
  // Before the app paints: Trustme Light's page colour for a person who chose it (static/trustme-theme.js). It blocks
  // the parser, so it is hashed (immutable) like the early script and a warm load doesn't ask for it again.
  const theme = addHashedScript(siteDir, join(HERE, "static", "trustme-theme.js"), "trustme-theme");
  const themeTag = `<script src="${theme}"></script>`;
  let themed = index.replace(
    /(<meta name="theme-color" content=")#[0-9a-fA-F]{6}(")/,
    `$1${WEB_COLORS.background}$2`,
  );
  if (themed === index) fail("index.html has no theme-color meta tag to set");
  themed = installTags(themed, install.apple);
  if (!themed.includes(themeTag)) {
    if (!themed.includes("</head>"))
      fail("index.html has no </head> to place the theme script before");
    themed = themed.replace("</head>", `${themeTag}\n</head>`);
  }
  if (!themed.includes(pwaTag)) {
    if (!themed.includes("</body>"))
      fail("index.html has no </body> to place the PWA bootstrap before");
    themed = themed.replace("</body>", `${pwaTag}\n</body>`);
  }
  // Right after the theme colour, ahead of the page's own blocking script: the bootstrap read starts as the page parses.
  const afterTheme = themed.replace(
    /<meta name="theme-color"[^>]*>/,
    (tag) => `${tag}\n<script async src="${early}"></script>`,
  );
  if (afterTheme === themed)
    fail("index.html has no theme-color meta tag to place the early script after");
  themed = afterTheme;
  // The page's own colour right after its stylesheet (which says #000000), so the first paint is Trustme's, not black.
  const coloured = themed.replace(
    /<link rel="stylesheet" href="\/nsh-page\.[0-9a-f]+\.css">/,
    (tag) =>
      `${tag}\n<style>html, body { background: ${WEB_COLORS.background}; color: ${WEB_COLORS.foreground}; }</style>`,
  );
  if (coloured === themed) fail("index.html has no page stylesheet to place the page colour after");
  themed = coloured;
  // The hints list what else the player will ask for, last in the head: the browser asks in the order it reads them, and
  // about fifty ahead of the stylesheet and the blocking scripts held the first paint back (6.5 s against 0.4 s on Slow 4G).
  const hints = startupHints(siteDir, themed);
  if (hints) {
    if (!themed.includes("</head>"))
      fail("index.html has no </head> to place the startup hints before");
    themed = themed.replace("</head>", `${hints}\n</head>`);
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
    // The early and theme scripts are copied under their digests above.
    if (name === "sw.js" || name === "trustme-early.js" || name === "trustme-theme.js") continue;
    const from = join(staticDir, name);
    if (!statSync(from).isFile()) continue;
    cpSync(from, join(siteDir, name));
  }
  const template = readFileSync(join(staticDir, "sw.js"), "utf8");
  const sw = template
    .replaceAll("__ICON_192__", icon192)
    .replaceAll("__ICON_512__", icon512)
    .replaceAll("__BACKGROUND__", WEB_COLORS.background)
    .replaceAll("__FOREGROUND__", WEB_COLORS.foreground)
    .replaceAll("__ACCENT__", WEB_COLORS.accent);
  if (/__[A-Z0-9_]+__/.test(sw)) fail("the service worker still has an unresolved placeholder");
  writeFileSync(join(siteDir, "sw.js"), sw);
  return manifest;
}

function expandHome(path) {
  if (path === "~") return homedir();
  return path.startsWith("~/") ? join(homedir(), path.slice(2)) : path;
}

/**
 * Builds the site into `out` (default packages/app/artifacts/web/trustme), replacing it. `options.appDir` is
 * packages/app; the build runs in a copy of it with Trustme's manifest (trustme-app.mjs). Returns the output path and
 * the manifest it wrote.
 */
export async function buildTrustmeWeb(options = {}) {
  const appDir = resolve(options.appDir ?? DEFAULT_APP);
  const out = resolve(expandHome(options.out ?? join(appDir, "artifacts/web/trustme")));
  const env = options.env ?? process.env;
  const stage = mkdtempSync(join(tmpdir(), "trustme-web-"));
  try {
    await withTrustmeApp(appDir, (dir) => runNshPackage(dir, stage, env));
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
