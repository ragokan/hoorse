// The beta manifest generator (scripts/beta-channel.mjs) against the committed nsh.json.
//   node --test scripts/beta-channel.test.mjs        (run from packages/app, through rb.sh)
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BETA, betaBuild, betaManifest } from "./beta-channel.mjs";

const base = JSON.parse(readFileSync(new URL("../nsh.json", import.meta.url), "utf8"));

test("build numbers: beta N of a train is 1010000NN, the release's is 999", () => {
  assert.equal(betaBuild("0.1.0", 1), 101000001);
  assert.equal(betaBuild("0.1.0", 12), 101000012);
  assert.equal(betaBuild("0.1.0", 998), 101000998);
  // The release takes 999, so a train's betas end at ...998.
  assert.equal(betaBuild("0.1.0", 998) + 1, 101000999);
  assert.equal(betaBuild("0.10.2", 3), 110020003);
  for (const bad of [0, 999, -1, 1.5, Number.NaN]) assert.throws(() => betaBuild("0.1.0", bad), /1\.\.998/);
  assert.throws(() => betaBuild("1.0.0", 1), /extend betaBuild/);
});

test("the beta's manifest changes the identity keys and nothing else", () => {
  const manifest = betaManifest(base, 1);
  assert.equal(manifest.name, "Hoorse Beta");
  assert.equal(manifest.id, "com.ragokan.hoorse.beta");
  assert.equal(manifest.version, "0.1.0");
  assert.equal(manifest.build, 101000001);
  assert.equal(manifest.dataDir, "${homeDir}/Library/Application Support/Hoorse Beta");
  assert.equal(manifest.window.title, "Hoorse Beta");
  assert.deepEqual(manifest.schemes, ["hoorse-beta"]);
  assert.equal(manifest.icon.macos, "assets/images/beta/icon-macos.png");
  assert.equal(manifest.icon.android.foreground, base.icon.android.foreground);
  assert.equal(manifest.icon.android.background, "#3B82F6");
  assert.equal(manifest.icon.ios, "assets/images/beta/icon.png");

  // Everything else is Hoorse's, byte for byte: put the beta's keys back and the manifests are equal.
  const restored = structuredClone(manifest);
  restored.name = base.name;
  restored.id = base.id;
  restored.version = base.version;
  restored.build = base.build;
  restored.dataDir = base.dataDir;
  restored.window.title = base.window.title;
  restored.schemes = base.schemes;
  restored.icon = base.icon;
  assert.deepEqual(restored, base);
  // The caller's manifest is not changed.
  assert.equal(base.name, "Hoorse");
});

test("the files the manifest names exist, and the scheme is one nsh accepts", () => {
  for (const icon of [BETA.icons.macos, BETA.icons.ios]) {
    assert.ok(existsSync(new URL(`../${icon}`, import.meta.url)), icon);
  }
  assert.match(BETA.scheme, /^[a-z][a-z0-9+.-]*$/);
  assert.notEqual(BETA.scheme, base.schemes[0]);
  assert.notEqual(BETA.androidId, base.id);
});

test("the data folder is the one the app reads its channel from", () => {
  const source = readFileSync(new URL("../src/core/native/app-channel.ts", import.meta.url), "utf8");
  const [, name] = /BETA_DATA_DIR_NAME = "([^"]+)"/.exec(source) ?? [];
  assert.equal(name, BETA.dataDirName);
  assert.ok(betaManifest(base).dataDir.endsWith(`/${name}`));
});

test("the Mac bundle id is Hoorse's with .beta, and the scripts take it from here", () => {
  const macos = readFileSync(new URL("./package-macos.sh", import.meta.url), "utf8");
  const stable = /^mac_id=(com\.ragokan\.hoorse)$/m.exec(macos)?.[1];
  assert.equal(stable, "com.ragokan.hoorse");
  assert.equal(BETA.macosId, `${stable}.beta`);
  assert.match(macos, /beta-channel\.mjs --get macosId/);
  const mobile = readFileSync(new URL("./package-mobile.sh", import.meta.url), "utf8");
  assert.match(mobile, /beta-channel\.mjs --get androidId/);
  assert.match(mobile, /beta-channel\.mjs --get iosId/);
});

test("a changed Hoorse manifest stops the beta instead of mixing identities", () => {
  assert.throws(() => betaManifest({ ...base, dataDir: "${homeDir}/.hoorse-nsh" }), /dataDir/);
  assert.throws(() => betaManifest({ ...base, window: { ...base.window, title: "Hoorse 2" } }), /window\.title/);
  assert.throws(() => betaManifest({ ...base, schemes: ["hoorse", "other"] }), /schemes/);
});

test("the command line writes the manifest and answers --get", () => {
  const dir = mkdtempSync(join(tmpdir(), "beta-channel-"));
  const out = join(dir, "nsh.json");
  const script = new URL("./beta-channel.mjs", import.meta.url).pathname;
  execFileSync("node", [script, new URL("../nsh.json", import.meta.url).pathname, out, "--beta-build", "7"], { stdio: "pipe" });
  const written = JSON.parse(readFileSync(out, "utf8"));
  assert.equal(written.build, 101000007);
  assert.equal(written.name, "Hoorse Beta");
  const get = (...args) => execFileSync("node", [script, "--get", ...args], { encoding: "utf8" }).trim();
  assert.equal(get("macosId"), "com.ragokan.hoorse.beta");
  assert.equal(get("androidId"), "com.ragokan.hoorse.beta");
  assert.equal(get("iosId"), "com.ragokan.hoorse.beta");
  assert.equal(get("build", "--beta-build", "3"), "101000003");
  assert.throws(() => get("nope"), /--get takes/);
});
