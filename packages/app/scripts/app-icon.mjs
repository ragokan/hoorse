#!/usr/bin/env node
// An icon of the app's own colour that macOS's and iOS's Dark icon style keep, for a packaged Hoorse Beta.
//
//   node scripts/app-icon.mjs <App.app> <#RRGGBB> [mark.svg]   Mac: compile the mark (default: Hoorse's) on that colour into App.app (Assets.car, CFBundleIconName)
//   node scripts/app-icon.mjs --ios <App.app> <nsh.json>   iPad: put the manifest's icon.ios in App.app's Assets.car with a dark variant of its own
//   node scripts/app-icon.mjs --check <App.app>            fail unless App.app has such an icon (a Mac or an iOS app)
//   node --test scripts/app-icon.test.mjs                  the checks of this file
//
// Why: nsh package makes the Mac's icon only as Contents/Resources/AppIcon.icns (from icon.macos) and the iOS app's as an
// asset catalog AppIcon with one 1024 px image (from icon.ios). With a Dark icon style (macOS: System Settings >
// Appearance, `defaults read -g AppleIconAppearanceTheme` = RegularDark, the default once the Mac is in Dark mode; iPadOS:
// Home Screen > Customize > Dark) the system draws every icon that has no dark variant of its own on a dark tile, so Hoorse
// Beta's azure tile came out black, the same as Hoorse's. The user: the blue logo in dark and light mode, always.
//
// Mac: an Icon Composer .icon made at package time from the mark in assets/images/source, with the channel's colour as its
// fill for the default and the dark appearance, compiled with Xcode's actool (the packaging host has Xcode). The icns stays
// for anything that reads AppIcon.icns directly. The fill goes in `fill-specializations` only: with a top-level `fill` as well,
// actool drops the dark entry and compiles the system's dark gradient in its place, which is the bug again (the test
// compiles both shapes).
//
// iOS: the same AppIcon with a second, dark image (the same PNG), compiled into a catalog together with nsh's launch screen
// assets (LaunchBackground, LaunchImage, made from the manifest's ios.launchScreen as nsh does): Assets.car holds both and
// the app has only one, so the new one must have everything the old one had or the launch screen is gone; that is checked.
// Tinted and Clear icon styles are the system's: it recolours every icon alike.
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const ICON_NAME = "AppIcon";
const MARK = fileURLToPath(new URL("../assets/images/source/hoorse-mark.svg", import.meta.url));
const ACTOOL_MIN = "27.0";

const parseHex = (hex) => {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!match) throw new Error(`app-icon: ${JSON.stringify(hex)} is not #RRGGBB`);
  return match.slice(1).map((part) => parseInt(part, 16) / 255);
};

/** "#3B82F6" as the colour string icon.json takes. */
export function srgb(hex) {
  const [r, g, b] = parseHex(hex).map((value) => value.toFixed(5));
  return `srgb:${r},${g},${b},1.00000`;
}

/** The icon.json of the mark on `hex`, the same in the default and the dark appearance. */
export function iconManifest(hex) {
  const fill = { solid: srgb(hex) };
  return {
    "fill-specializations": [{ value: fill }, { appearance: "dark", value: fill }],
    groups: [
      {
        lighting: "individual",
        specular: false,
        shadow: { kind: "none", opacity: 0 },
        translucency: { enabled: false, value: 0 },
        layers: [{ name: "mark", "image-name": "mark.svg", glass: false, position: { scale: 0.8, "translation-in-points": [0, 0] } }],
      },
    ],
    "supported-platforms": { squares: ["macOS"] },
  };
}

const withTmp = (prefix, run) => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  try {
    return run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

/** actool on `input` into `outDir`. Absolute paths only: actool resolves a relative --compile dir against the first directory it was run in. */
function actool(input, outDir, work, platformArgs) {
  mkdirSync(outDir, { recursive: true });
  const log = execFileSync(
    "xcrun",
    [
      "actool", input, "--compile", resolve(outDir), "--output-format", "human-readable-text", "--notices", "--warnings", "--errors",
      "--output-partial-info-plist", join(work, "partial.plist"), "--app-icon", ICON_NAME, ...platformArgs,
    ],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
  if (!existsSync(join(outDir, "Assets.car"))) throw new Error(`app-icon: actool made no Assets.car: ${log}`);
}

/** Compile `manifest` and the mark into `outDir` (Assets.car and AppIcon.icns), for a Mac app. */
export function compileIcon(manifest, outDir, mark = MARK) {
  withTmp("app-icon-", (work) => {
    const icon = join(work, `${ICON_NAME}.icon`);
    mkdirSync(join(icon, "Assets"), { recursive: true });
    copyFileSync(mark, join(icon, "Assets", "mark.svg"));
    writeFileSync(join(icon, "icon.json"), `${JSON.stringify(manifest, null, 2)}\n`);
    actool(icon, outDir, work, ["--include-all-app-icons", "--platform", "macosx", "--minimum-deployment-target", ACTOOL_MIN, "--target-device", "mac"]);
  });
}

/** What an Assets.car holds that matters here. */
export function inspectCar(car) {
  const entries = JSON.parse(execFileSync("xcrun", ["assetutil", "--info", car], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }));
  const isIcon = (e) => e.Name === ICON_NAME;
  return {
    // Mac: the icon's stack for the dark appearance; iOS: a dark image of the icon.
    darkIcon: entries.some((e) => isIcon(e) && (e.Appearance === "NSAppearanceNameDarkAqua" || e.Appearance === "UIAppearanceDark")),
    // Mac: the dark icon sits on the system's dark gradient instead of its own fill.
    systemDarkGradient: entries.some((e) => e.AssetType === "Named Gradient" && /system-dark$/.test(e.Name ?? "")),
    // The named assets of the catalog (the icon, the launch screen's).
    names: [...new Set(entries.filter((e) => ["Image", "Color", "MultiSized Image", "Data", "Vector"].includes(e.AssetType) && e.Name).map((e) => e.Name))].sort(),
  };
}

const isIosApp = (app) => !existsSync(join(app, "Contents"));

/** Throws unless `app` names its asset catalog icon and that icon has its own dark variant. */
export function checkApp(app) {
  const ios = isIosApp(app);
  const plist = join(ios ? app : join(app, "Contents"), "Info.plist");
  const key = ios ? "CFBundleIcons.CFBundlePrimaryIcon.CFBundleIconName" : "CFBundleIconName";
  const read = spawnSync("plutil", ["-extract", key, "raw", "-o", "-", plist], { encoding: "utf8" });
  const name = read.status === 0 ? read.stdout.trim() : "";
  if (name !== ICON_NAME) throw new Error(`${app}: Info.plist has no ${key} ${ICON_NAME}`);
  const car = ios ? join(app, "Assets.car") : join(app, "Contents", "Resources", "Assets.car");
  if (!existsSync(car)) throw new Error(`${app} has no ${ios ? "Assets.car" : "Contents/Resources/Assets.car"}`);
  const { darkIcon, systemDarkGradient } = inspectCar(car);
  const style = ios ? "the Dark icon style" : "the Dark icon style (macOS)";
  if (!darkIcon) throw new Error(`${app}: Assets.car has no dark ${ICON_NAME}, so ${style} draws its tile black`);
  if (systemDarkGradient) throw new Error(`${app}: the dark ${ICON_NAME} is on the system's dark gradient, not the icon's own fill`);
}

/** Put the Mac icon, `mark` on `hex`, into `app` (before it is signed) and check it. */
export function addIcon(app, hex, mark = MARK) {
  withTmp("app-icon-out-", (work) => {
    compileIcon(iconManifest(hex), work, mark);
    copyFileSync(join(work, "Assets.car"), join(app, "Contents", "Resources", "Assets.car"));
  });
  execFileSync("plutil", ["-replace", "CFBundleIconName", "-string", ICON_NAME, join(app, "Contents", "Info.plist")]);
  checkApp(app);
}

/** The asset catalog of an iOS app: the icon (light and dark: the same PNG) and, when there is one, nsh's launch screen. */
export function writeIosCatalog(dir, { icon, launch }) {
  const info = { author: "nsh", version: 1 };
  const write = (path, json) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), `${JSON.stringify(json, null, 2)}\n`);
  };
  write("Assets.xcassets/Contents.json", { info });
  const set = join(dir, "Assets.xcassets", `${ICON_NAME}.appiconset`);
  mkdirSync(set, { recursive: true });
  copyFileSync(icon, join(set, "icon.png"));
  copyFileSync(icon, join(set, "icon-dark.png"));
  write(`Assets.xcassets/${ICON_NAME}.appiconset/Contents.json`, {
    images: [
      { filename: "icon.png", idiom: "universal", platform: "ios", size: "1024x1024" },
      { appearances: [{ appearance: "luminosity", value: "dark" }], filename: "icon-dark.png", idiom: "universal", platform: "ios", size: "1024x1024" },
    ],
    info,
  });
  if (!launch) return;
  const [red, green, blue] = parseHex(launch.background).map((value) => value.toFixed(3));
  write("Assets.xcassets/LaunchBackground.colorset/Contents.json", {
    colors: [{ color: { "color-space": "srgb", components: { alpha: "1.000", blue, green, red } }, idiom: "universal" }],
    info,
  });
  mkdirSync(join(dir, "Assets.xcassets", "LaunchImage.imageset"), { recursive: true });
  copyFileSync(launch.image, join(dir, "Assets.xcassets", "LaunchImage.imageset", "light.png"));
  write("Assets.xcassets/LaunchImage.imageset/Contents.json", { images: [{ filename: "light.png", idiom: "universal", scale: "3x" }], info });
}

/** Compile an asset catalog directory with an AppIcon into `outDir` (Assets.car and the icon's PNGs). `platform` is iphoneos or iphonesimulator. */
export function compileXcassets(xcassets, outDir, platform = "iphoneos") {
  withTmp("app-icon-ios-", (work) => {
    actool(xcassets, outDir, work, ["--platform", platform, "--minimum-deployment-target", ACTOOL_MIN, "--target-device", "iphone", "--target-device", "ipad"]);
  });
}

/** Compile an iOS `catalog` (see writeIosCatalog) into `outDir`. */
export function compileIosCatalog(catalog, outDir, platform = "iphoneos") {
  withTmp("app-icon-cat-", (work) => {
    writeIosCatalog(work, catalog);
    compileXcassets(join(work, "Assets.xcassets"), outDir, platform);
  });
}

/** Give the iOS `app` (before it is signed) the icon and launch screen of `manifest` (an nsh.json) with a dark icon of its own, and check it. */
export function addIosIcon(app, manifestPath) {
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const from = (path) => resolve(dirname(manifestPath), path);
  const launchScreen = manifest.ios?.launchScreen;
  const catalog = {
    icon: from(manifest.icon.ios),
    launch: launchScreen ? { background: launchScreen.background, image: from(launchScreen.image) } : undefined,
  };
  const car = join(app, "Assets.car");
  const had = inspectCar(car).names;
  const platform = readPlistString(join(app, "Info.plist"), "DTPlatformName") === "iphonesimulator" ? "iphonesimulator" : "iphoneos";
  withTmp("app-icon-out-", (work) => {
    compileIosCatalog(catalog, work, platform);
    const now = inspectCar(join(work, "Assets.car")).names;
    const lost = had.filter((name) => !now.includes(name));
    if (lost.length > 0) throw new Error(`app-icon: the new Assets.car lacks ${lost.join(", ")}, which nsh's has (from ${manifestPath}); extend writeIosCatalog`);
    copyFileSync(join(work, "Assets.car"), car);
  });
  checkApp(app);
}

const readPlistString = (plist, key) => {
  const read = spawnSync("plutil", ["-extract", key, "raw", "-o", "-", plist], { encoding: "utf8" });
  return read.status === 0 ? read.stdout.trim() : "";
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [first, second, third] = process.argv.slice(2);
  try {
    if (first === "--check" && second) {
      checkApp(second);
      console.log(`${second}: has its own dark icon`);
    } else if (first === "--ios" && second && third) {
      addIosIcon(second, third);
      console.log(`${second}: icon and launch screen from ${third} compiled into Assets.car, with a dark icon`);
    } else if (first && second && !first.startsWith("--")) {
      addIcon(first, second, third ? resolve(third) : undefined);
      console.log(`${first}: icon ${third ?? "(Hoorse's mark)"} on ${second} compiled into Assets.car`);
    } else {
      throw new Error("usage: app-icon.mjs <App.app> <#RRGGBB> [mark.svg] | --ios <App.app> <nsh.json> | --check <App.app>");
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
