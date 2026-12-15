#!/usr/bin/env node
// An Icon Composer icon for a packaged Mac app, so macOS keeps the icon's colour when the user's Icon style is Dark.
//
//   node scripts/mac-app-icon.mjs <App.app> <#RRGGBB>   compile the Hoorse mark on that colour into App.app (Assets.car, CFBundleIconName)
//   node scripts/mac-app-icon.mjs --check <App.app>     fail unless App.app has such an icon
//   node --test scripts/mac-app-icon.test.mjs           the checks of this file
//
// Why: nsh package makes only Contents/Resources/AppIcon.icns from icon.macos. With "Icon and widget style: Dark" (System
// Settings > Appearance; `defaults read -g AppleIconAppearanceTheme` = RegularDark; the default once the Mac is in Dark
// mode) macOS draws every icon that has no dark variant of its own on a dark tile, so Hoorse Beta's azure tile came out
// black, the same as Hoorse's. An asset catalog icon (Assets.car, named by CFBundleIconName) can carry a dark variant.
// The .icon below is made at package time from the mark in assets/images/source, with the channel's colour as its fill for
// the default and the dark appearance, then compiled with Xcode's actool (the packaging host has Xcode). The icns stays
// for anything that reads AppIcon.icns directly.
//
// The fill goes in `fill-specializations` only: with a top-level `fill` as well, actool drops the dark entry and compiles
// the system's dark gradient in its place, which is the bug again (mac-app-icon.test.mjs compiles both shapes).
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const ICON_NAME = "AppIcon";
const MARK = fileURLToPath(new URL("../assets/images/source/hoorse-mark.svg", import.meta.url));

/** "#3B82F6" as the colour string icon.json takes. */
export function srgb(hex) {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!match) throw new Error(`mac-app-icon: ${JSON.stringify(hex)} is not #RRGGBB`);
  const [r, g, b] = match.slice(1).map((part) => (parseInt(part, 16) / 255).toFixed(5));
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

/** Compile `manifest` and the mark into `outDir` (Assets.car and AppIcon.icns). Absolute paths only: actool resolves a relative --compile dir against the first directory it was run in. */
export function compileIcon(manifest, outDir) {
  const work = mkdtempSync(join(tmpdir(), "mac-app-icon-"));
  try {
    const icon = join(work, `${ICON_NAME}.icon`);
    mkdirSync(join(icon, "Assets"), { recursive: true });
    copyFileSync(MARK, join(icon, "Assets", "mark.svg"));
    writeFileSync(join(icon, "icon.json"), `${JSON.stringify(manifest, null, 2)}\n`);
    mkdirSync(outDir, { recursive: true });
    const log = execFileSync(
      "xcrun",
      [
        "actool", icon, "--compile", resolve(outDir), "--output-format", "human-readable-text", "--notices", "--warnings", "--errors",
        "--output-partial-info-plist", join(work, "partial.plist"), "--app-icon", ICON_NAME, "--include-all-app-icons",
        "--platform", "macosx", "--minimum-deployment-target", "27.0", "--target-device", "mac",
      ],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
    if (!existsSync(join(outDir, "Assets.car"))) throw new Error(`mac-app-icon: actool made no Assets.car: ${log}`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** What an Assets.car holds that matters here: a dark icon of its own, and whether that dark icon sits on the system's dark gradient. */
export function inspectCar(car) {
  const entries = JSON.parse(execFileSync("xcrun", ["assetutil", "--info", car], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }));
  return {
    darkIcon: entries.some((e) => e.AssetType === "IconImageStack" && e.Name === ICON_NAME && e.Appearance === "NSAppearanceNameDarkAqua"),
    systemDarkGradient: entries.some((e) => e.AssetType === "Named Gradient" && /system-dark$/.test(e.Name ?? "")),
  };
}

/** Throws unless `app` names its asset catalog icon and that icon has its own dark variant. */
export function checkApp(app) {
  const plist = join(app, "Contents", "Info.plist");
  const read = spawnSync("plutil", ["-extract", "CFBundleIconName", "raw", "-o", "-", plist], { encoding: "utf8" });
  const name = read.status === 0 ? read.stdout.trim() : "";
  if (name !== ICON_NAME) throw new Error(`${app}: Info.plist has no CFBundleIconName ${ICON_NAME} (the icon is AppIcon.icns alone, which macOS's Dark icon style draws black)`);
  const car = join(app, "Contents", "Resources", "Assets.car");
  if (!existsSync(car)) throw new Error(`${app} has no Contents/Resources/Assets.car`);
  const { darkIcon, systemDarkGradient } = inspectCar(car);
  if (!darkIcon) throw new Error(`${app}: Assets.car has no dark ${ICON_NAME}`);
  if (systemDarkGradient) throw new Error(`${app}: the dark ${ICON_NAME} is on the system's dark gradient, not the icon's own fill`);
}

/** Put the icon on `hex` into `app` (before it is signed) and check it. */
export function addIcon(app, hex) {
  const work = mkdtempSync(join(tmpdir(), "mac-app-icon-out-"));
  try {
    compileIcon(iconManifest(hex), work);
    copyFileSync(join(work, "Assets.car"), join(app, "Contents", "Resources", "Assets.car"));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  execFileSync("plutil", ["-replace", "CFBundleIconName", "-string", ICON_NAME, join(app, "Contents", "Info.plist")]);
  checkApp(app);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [first, second] = process.argv.slice(2);
  try {
    if (first === "--check" && second) {
      checkApp(second);
      console.log(`${second}: has its own dark icon`);
    } else if (first && second && !first.startsWith("--")) {
      addIcon(first, second);
      console.log(`${first}: icon ${second} compiled into Assets.car`);
    } else {
      throw new Error("usage: mac-app-icon.mjs <App.app> <#RRGGBB> | --check <App.app>");
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
