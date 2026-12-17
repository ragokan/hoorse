// The icon step of the beta packages (scripts/app-icon.mjs) and its place in the package scripts.
//   node --test scripts/app-icon.test.mjs        (run from packages/app, through rb.sh; the compile tests need Xcode's actool)
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { CHANNELS, channelManifest } from "./channel.mjs";
import { addIcon, addIosIcon, checkApp, compileIcon, compileIosCatalog, compileXcassets, iconManifest, inspectCar, srgb } from "./app-icon.mjs";

const hasActool = process.platform === "darwin" && spawnSync("xcrun", ["--find", "actool"], { stdio: "ignore" }).status === 0;
// actool compiles for the minimum deployment target (27.0) only with that SDK: a hosted runner's macOS 15.5
// SDK warns and makes no Assets.car, so the compile tests run where Xcode has the macOS 27 SDK.
const sdk = hasActool ? spawnSync("xcrun", ["--sdk", "macosx", "--show-sdk-version"], { encoding: "utf8" }).stdout.trim() : "";
const needsXcode = !hasActool
  ? "no Xcode actool on this host"
  : Number.parseFloat(sdk) < 27
    ? `the macOS SDK is ${sdk || "unknown"}; actool compiles icons for 27.0 only with SDK 27`
    : false;
const app = (path) => new URL(`../${path}`, import.meta.url).pathname;
const base = JSON.parse(readFileSync(new URL("../nsh.json", import.meta.url), "utf8"));
const BETA = CHANNELS.beta;
const beta = channelManifest(base, "beta", 1);

const withDir = (run) => {
  const dir = mkdtempSync(join(tmpdir(), "app-icon-test-"));
  try {
    return run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

/** The asset catalog nsh makes for an iOS app: one 1024 px icon and the launch screen, no dark icon. */
function nshCatalog(dir) {
  const info = { author: "nsh", version: 1 };
  const put = (path, json) => {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), JSON.stringify(json));
  };
  const set = join(dir, "Assets.xcassets", "AppIcon.appiconset");
  mkdirSync(set, { recursive: true });
  cpSync(app(beta.icon.ios), join(set, "icon.png"));
  put("Assets.xcassets/Contents.json", { info });
  put("Assets.xcassets/AppIcon.appiconset/Contents.json", { images: [{ filename: "icon.png", idiom: "universal", platform: "ios", size: "1024x1024" }], info });
  put("Assets.xcassets/LaunchBackground.colorset/Contents.json", {
    colors: [{ color: { "color-space": "srgb", components: { alpha: "1.000", blue: "0.000", green: "0.000", red: "0.000" } }, idiom: "universal" }],
    info,
  });
  mkdirSync(join(dir, "Assets.xcassets", "LaunchImage.imageset"), { recursive: true });
  cpSync(app(base.ios.launchScreen.image), join(dir, "Assets.xcassets", "LaunchImage.imageset", "light.png"));
  put("Assets.xcassets/LaunchImage.imageset/Contents.json", { images: [{ filename: "light.png", idiom: "universal", scale: "3x" }], info });
}

/** An iOS app the way nsh packages it: Info.plist naming the icon, and nsh's Assets.car. */
function nshIosApp(dir, manifest) {
  const path = join(dir, "Beta.app");
  mkdirSync(path, { recursive: true });
  writeFileSync(
    join(path, "Info.plist"),
    '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>DTPlatformName</key><string>iphoneos</string><key>CFBundleIcons</key><dict><key>CFBundlePrimaryIcon</key><dict><key>CFBundleIconName</key><string>AppIcon</string></dict></dict></dict></plist>',
  );
  nshCatalog(join(dir, "nsh-catalog"));
  compileXcassets(join(dir, "nsh-catalog", "Assets.xcassets"), join(dir, "nsh-out"));
  cpSync(join(dir, "nsh-out", "Assets.car"), join(path, "Assets.car"));
  // The manifest sits where the repo's does, so its relative image paths resolve.
  const manifestPath = app(`.app-icon-test-${process.pid}.json`);
  writeFileSync(manifestPath, JSON.stringify(manifest));
  return { path, manifestPath };
}

test("colours: #RRGGBB becomes the srgb string icon.json takes", () => {
  assert.equal(srgb("#3B82F6"), "srgb:0.23137,0.50980,0.96471,1.00000");
  assert.equal(srgb("#000000"), "srgb:0.00000,0.00000,0.00000,1.00000");
  assert.throws(() => srgb("3B82F6"), /not #RRGGBB/);
  assert.throws(() => srgb("#3B82F"), /not #RRGGBB/);
});

test("the Mac manifest fills the default and the dark appearance alike, and has no top-level fill", () => {
  const manifest = iconManifest("#3B82F6");
  const solid = { solid: "srgb:0.23137,0.50980,0.96471,1.00000" };
  assert.deepEqual(manifest["fill-specializations"], [{ value: solid }, { appearance: "dark", value: solid }]);
  // A top-level fill makes actool drop the dark entry above.
  assert.equal("fill" in manifest, false);
  assert.equal(manifest.groups[0].layers[0]["image-name"], "mark.svg");
});

test("the channel package scripts put the icon in before they sign, in the channel's colour", () => {
  const macos = readFileSync(new URL("./package-macos.sh", import.meta.url), "utf8");
  const icon = macos.indexOf('node scripts/app-icon.mjs "$app" "$(node scripts/channel.mjs "$channel" --get iconFill)" "$(node scripts/channel.mjs "$channel" --get iconMark)"');
  const sign = macos.indexOf('sign_app "$app"');
  assert.ok(icon > 0, "package-macos.sh does not run app-icon.mjs for the channel");
  assert.ok(sign > icon, "the icon has to be in the bundle before it is signed");
  assert.equal(BETA.icons.macosFill, "#3B82F6");
  assert.equal(CHANNELS.trustme.icons.macosFill, "#1A73E8");
  assert.equal(CHANNELS.trustme.icons.macosMark, "assets/images/source/trustme-mark.svg");
  assert.equal(CHANNELS.trustme.icons.ios, "assets/images/trustme/icon.png");

  const mobile = readFileSync(new URL("./package-mobile.sh", import.meta.url), "utf8");
  assert.match(mobile, /node scripts\/app-icon\.mjs --ios "\$1" "\$mirror\/nsh\.json"/);
  // Unsigned: after nsh package, before the lock is let go. Signed: before the second signature.
  const unsigned = mobile.indexOf('mirror_nsh_package --target ios --out "$ios_out"');
  assert.ok(mobile.indexOf('ios_channel_icon "$(first_app "$ios_out")"', unsigned) > unsigned);
  const signed = mobile.indexOf('mirror_nsh_package --target ios --sign "$identity"');
  const resign = mobile.indexOf('codesign --force --sign "$identity" --entitlements', signed);
  assert.ok(mobile.indexOf("ios_channel_icon", signed) > signed && resign > mobile.indexOf("ios_channel_icon", signed));
});

test("a Mac app with only AppIcon.icns is refused: that is the icon macOS made black", { skip: needsXcode }, () => {
  withDir((dir) => {
    const mac = join(dir, "Beta.app");
    mkdirSync(join(mac, "Contents", "Resources"), { recursive: true });
    writeFileSync(
      join(mac, "Contents", "Info.plist"),
      '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleIconFile</key><string>AppIcon</string></dict></plist>',
    );
    assert.throws(() => checkApp(mac), /CFBundleIconName/);
    addIcon(mac, BETA.icons.macosFill);
    checkApp(mac);
  });
});

test("the Mac manifest compiles to a dark icon of its own; with a top-level fill it compiles to the system's dark gradient", { skip: needsXcode }, () => {
  withDir((dir) => {
    compileIcon(iconManifest("#3B82F6"), join(dir, "own"));
    const own = inspectCar(join(dir, "own", "Assets.car"));
    assert.deepEqual([own.darkIcon, own.systemDarkGradient], [true, false]);
    // The paired case: the assertion above can fail. This shape is the bug (the dark fill is not the icon's).
    compileIcon({ ...iconManifest("#3B82F6"), fill: { solid: srgb("#3B82F6") } }, join(dir, "broken"));
    const broken = inspectCar(join(dir, "broken", "Assets.car"));
    assert.deepEqual([broken.darkIcon, broken.systemDarkGradient], [true, true]);
  });
});

test("an iOS app the way nsh packages it has no dark icon; the step gives it one and keeps the launch screen", { skip: needsXcode }, () => {
  withDir((dir) => {
    const { path, manifestPath } = nshIosApp(dir, beta);
    try {
      const before = inspectCar(join(path, "Assets.car"));
      assert.equal(before.darkIcon, false);
      assert.deepEqual(before.names, ["AppIcon", "LaunchBackground", "LaunchImage"]);
      assert.throws(() => checkApp(path), /no dark AppIcon/);
      addIosIcon(path, manifestPath);
      checkApp(path);
      assert.deepEqual(inspectCar(join(path, "Assets.car")).names, ["AppIcon", "LaunchBackground", "LaunchImage"]);
    } finally {
      rmSync(manifestPath, { force: true });
    }
  });
});

test("a catalog without the launch screen of the one it replaces is refused", { skip: needsXcode }, () => {
  withDir((dir) => {
    const { path, manifestPath } = nshIosApp(dir, { ...beta, ios: { ...beta.ios, launchScreen: undefined } });
    try {
      assert.throws(() => addIosIcon(path, manifestPath), /lacks LaunchBackground, LaunchImage/);
    } finally {
      rmSync(manifestPath, { force: true });
    }
  });
});

test("the iOS catalog compiles a dark icon (and the launch screen); without the dark entry the same compile has none", { skip: needsXcode }, () => {
  withDir((dir) => {
    compileIosCatalog({ icon: app(beta.icon.ios), launch: { background: "#000000", image: app(base.ios.launchScreen.image) } }, join(dir, "dark"));
    assert.equal(inspectCar(join(dir, "dark", "Assets.car")).darkIcon, true);
    // The paired case: the check can fail (this is nsh's catalog).
    nshCatalog(join(dir, "nsh"));
    compileXcassets(join(dir, "nsh", "Assets.xcassets"), join(dir, "plain"));
    assert.equal(inspectCar(join(dir, "plain", "Assets.car")).darkIcon, false);
  });
});
