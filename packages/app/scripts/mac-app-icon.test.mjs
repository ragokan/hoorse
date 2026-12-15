// The Mac app icon step (scripts/mac-app-icon.mjs) and its place in the beta package script.
//   node --test scripts/mac-app-icon.test.mjs        (run from packages/app, through rb.sh; the compile tests need Xcode's actool)
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BETA } from "./beta-channel.mjs";
import { addIcon, checkApp, compileIcon, iconManifest, inspectCar, srgb } from "./mac-app-icon.mjs";

const hasActool = process.platform === "darwin" && spawnSync("xcrun", ["--find", "actool"], { stdio: "ignore" }).status === 0;
const needsXcode = hasActool ? false : "no Xcode actool on this host";

const withDir = (run) => {
  const dir = mkdtempSync(join(tmpdir(), "mac-app-icon-test-"));
  try {
    return run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

test("colours: #RRGGBB becomes the srgb string icon.json takes", () => {
  assert.equal(srgb("#3B82F6"), "srgb:0.23137,0.50980,0.96471,1.00000");
  assert.equal(srgb("#000000"), "srgb:0.00000,0.00000,0.00000,1.00000");
  assert.throws(() => srgb("3B82F6"), /not #RRGGBB/);
  assert.throws(() => srgb("#3B82F"), /not #RRGGBB/);
});

test("the manifest fills the default and the dark appearance alike, and has no top-level fill", () => {
  const manifest = iconManifest("#3B82F6");
  const solid = { solid: "srgb:0.23137,0.50980,0.96471,1.00000" };
  assert.deepEqual(manifest["fill-specializations"], [{ value: solid }, { appearance: "dark", value: solid }]);
  // A top-level fill makes actool drop the dark entry above.
  assert.equal("fill" in manifest, false);
  assert.equal(manifest.groups[0].layers[0]["image-name"], "mark.svg");
});

test("the beta package script puts the icon in before it signs, in the channel's colour", () => {
  const macos = readFileSync(new URL("./package-macos.sh", import.meta.url), "utf8");
  const icon = macos.indexOf('node scripts/mac-app-icon.mjs "$app" "$(node scripts/beta-channel.mjs --get iconFill)"');
  const sign = macos.indexOf('sign_app "$app"');
  assert.ok(icon > 0, "package-macos.sh does not run mac-app-icon.mjs for the beta");
  assert.ok(sign > icon, "the icon has to be in the bundle before it is signed");
  assert.equal(BETA.icons.macosFill, "#3B82F6");
});

test("an app with only AppIcon.icns is refused: that is the icon macOS made black", { skip: needsXcode }, () => {
  withDir((dir) => {
    const app = join(dir, "Beta.app");
    mkdirSync(join(app, "Contents", "Resources"), { recursive: true });
    writeFileSync(
      join(app, "Contents", "Info.plist"),
      '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleIconFile</key><string>AppIcon</string></dict></plist>',
    );
    assert.throws(() => checkApp(app), /CFBundleIconName/);
    addIcon(app, BETA.icons.macosFill);
    checkApp(app);
  });
});

test("the manifest compiles to a dark icon of its own; with a top-level fill it compiles to the system's dark gradient", { skip: needsXcode }, () => {
  withDir((dir) => {
    compileIcon(iconManifest("#3B82F6"), join(dir, "own"));
    assert.deepEqual(inspectCar(join(dir, "own", "Assets.car")), { darkIcon: true, systemDarkGradient: false });
    // The paired case: the assertion above can fail. This shape is the bug (the dark fill is not the icon's).
    compileIcon({ ...iconManifest("#3B82F6"), fill: { solid: srgb("#3B82F6") } }, join(dir, "broken"));
    assert.deepEqual(inspectCar(join(dir, "broken", "Assets.car")), { darkIcon: true, systemDarkGradient: true });
  });
});
