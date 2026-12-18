// The channel manifest generator (scripts/channel.mjs) against the committed nsh.json.
//   node --test scripts/channel.test.mjs        (run from packages/app, through rb.sh)
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BETA_TRAIN_VERSION, CHANNELS, betaBuild, channelManifest, trustmeServer, trustmeServerModule } from "./channel.mjs";

const base = JSON.parse(readFileSync(new URL("../nsh.json", import.meta.url), "utf8"));
const app = (path) => new URL(`../${path}`, import.meta.url);
const script = new URL("./channel.mjs", import.meta.url).pathname;
const get = (...args) => execFileSync("node", [script, ...args], { encoding: "utf8" }).trim();

/** `manifest` with every key a channel may change put back to Hoorse's (keys Hoorse lacks are removed). */
function restore(manifest) {
  const restored = structuredClone(manifest);
  for (const key of ["name", "id", "version", "build", "dataDir", "schemes", "icon", "theme", "resolve", "web", "android"]) {
    if (key in base) restored[key] = structuredClone(base[key]);
    else delete restored[key];
  }
  restored.window.title = base.window.title;
  restored.ios.launchScreen = base.ios.launchScreen;
  restored.android.launchScreen = base.android.launchScreen;
  restored.ios.infoPlist = base.ios.infoPlist;
  restored.capabilities.webview = base.capabilities.webview;
  return restored;
}

test("build numbers: beta N of a train is 1010000NN, the release's is 999", () => {
  assert.equal(betaBuild("0.1.0", 1), 101000001);
  assert.equal(betaBuild("0.1.0", 12), 101000012);
  assert.equal(betaBuild("0.1.0", 998), 101000998);
  // The release takes 999, so a train's betas end at ...998.
  assert.equal(betaBuild("0.1.0", 998) + 1, 101000999);
  assert.equal(betaBuild("0.10.2", 3), 110020003);
  for (const bad of [0, 999, -1, 1.5, Number.NaN]) assert.throws(() => betaBuild("0.1.0", bad), /1\.\.998/);
  // The release takes the 999 of its own version: nsh.json's build is that of its version.
  assert.equal(base.build, betaBuild(base.version, 998) + 1);
  assert.throws(() => betaBuild("1.0.0", 1), /extend betaBuild/);
});

test("the beta's manifest changes the identity keys and nothing else", () => {
  const manifest = channelManifest(base, "beta", 1);
  assert.equal(manifest.name, "Hoorse Beta");
  assert.equal(manifest.id, "com.ragokan.hoorse.beta");
  assert.equal(manifest.version, BETA_TRAIN_VERSION);
  assert.equal(manifest.build, betaBuild(BETA_TRAIN_VERSION, 1));
  assert.deepEqual(manifest.android.libraries, base.android.libraries);
  assert.equal(manifest.dataDir, "${homeDir}/Library/Application Support/Hoorse Beta");
  assert.equal(manifest.window.title, "Hoorse Beta");
  assert.deepEqual(manifest.schemes, ["hoorse-beta"]);
  assert.equal(manifest.icon.macos, "assets/images/beta/icon-macos.png");
  assert.equal(manifest.icon.android.foreground, base.icon.android.foreground);
  assert.equal(manifest.icon.android.background, "#3B82F6");
  assert.equal(manifest.icon.ios, "assets/images/beta/icon.png");
  assert.equal("web" in manifest.icon, false);
  assert.equal("web" in manifest, false);
  // Hoorse's theme, launch screen and resolve conditions: the beta is Hoorse's code as it is.
  assert.equal(manifest.theme, base.theme);
  assert.deepEqual(manifest.resolve, base.resolve);
  assert.deepEqual(manifest.ios.launchScreen, base.ios.launchScreen);
  assert.deepEqual(restore(manifest), base);
  // Without a number the beta is beta 1, never Hoorse's train.
  assert.equal(channelManifest(base, "beta").build, betaBuild(BETA_TRAIN_VERSION, 1));
  // The caller's manifest is not changed.
  assert.equal(base.name, "Hoorse");
});

test("Trustme's manifest: its identity, icons, theme and the hoorse-trustme condition, and nothing else", () => {
  const manifest = channelManifest(base, "trustme");
  assert.equal(manifest.name, "Trustme");
  assert.equal(manifest.id, "com.ragokan.trustme.nsh");
  assert.equal(manifest.dataDir, "${homeDir}/Library/Application Support/Trustme");
  assert.equal(manifest.window.title, "Trustme");
  assert.deepEqual(manifest.schemes, ["trustme"]);
  assert.deepEqual(manifest.icon, {
    ios: "assets/images/trustme/icon.png",
    android: {
      foreground: "assets/images/trustme/android-icon-foreground.png",
      background: "#1A73E8",
      monochrome: "assets/images/trustme/android-icon-foreground.png",
    },
    macos: "assets/images/trustme/icon-macos.png",
    web: "assets/images/trustme/icon.png",
  });
  assert.deepEqual(manifest.web, { base: "/" });
  assert.equal(manifest.theme, "trustme-theme.json");
  assert.deepEqual(manifest.resolve.conditions, [...base.resolve.conditions, "hoorse-trustme"]);
  assert.deepEqual(manifest.resolve.alias, base.resolve.alias);
  assert.deepEqual(manifest.ios.launchScreen, { background: "#FFFFFF", image: "assets/images/trustme/splash-icon-3x.png" });
  assert.deepEqual(manifest.android.launchScreen, manifest.ios.launchScreen);
  assert.match(manifest.ios.infoPlist.NSLocalNetworkUsageDescription, /^Trustme /);
  // Trustme's own background/foreground notification resources (an AAR of the same names as Hoorse's, first in the app's libraries).
  assert.deepEqual(manifest.android.libraries, ["ext/hoorse-push/android/libs/trustme-push-res.aar", ...(base.android.libraries ?? [])]);
  assert.equal(manifest.android.targetSdk, base.android.targetSdk);
  // The sign-in web view may show Cloudflare Access's and Google's sign-in pages (src/trustme/connect/access.ts SIGN_IN_HOSTS).
  assert.deepEqual(manifest.capabilities.webview, {
    ...base.capabilities.webview,
    hosts: [...base.capabilities.webview.hosts, "*.cloudflareaccess.com", "accounts.google.com", "*.google.com", "*.gstatic.com", "accounts.youtube.com"],
  });
  assert.deepEqual(base.capabilities.webview.hosts, []);
  assert.deepEqual(restore(manifest), base);
});

test("each channel's push resources define the notification icon and colour the crate's meta-data names", () => {
  const push = (path) => app(`ext/hoorse-push/${path}`).pathname;
  const entry = (aar, name) => execFileSync("unzip", ["-p", push(`android/libs/${aar}.aar`), name]);
  for (const [aar, icon, color] of [
    ["hoorse-push-res", "notification-icon.png", "#20744A"],
    ["trustme-push-res", "trustme/notification-icon.png", "#1A73E8"],
  ]) {
    assert.deepEqual(entry(aar, "res/drawable-xxxhdpi/notification_icon.png"), readFileSync(app(`assets/images/${icon}`)));
    assert.match(entry(aar, "res/values/values.xml").toString("utf8"), new RegExp(`<color name="notification_icon_color">${color}</color>`));
    const r = entry(aar, "R.txt").toString("utf8");
    assert.match(r, /\bnotification_icon\b/);
    assert.match(r, /\bnotification_icon_color\b/);
  }
  // No placeholder: the shared test host reads no app's nsh.json and leaves it empty, which aapt2 rejects.
  const cargo = readFileSync(push("Cargo.toml"), "utf8");
  assert.ok(cargo.includes('android:resource="@drawable/notification_icon"'));
  assert.ok(cargo.includes('android:resource="@color/notification_icon_color"'));
  assert.ok(!cargo.includes("${"));
  assert.equal(base.android.manifestPlaceholders, undefined);
  assert.ok(base.android.libraries === undefined || !base.android.libraries.some((lib) => lib.includes("trustme")));
});

test("Trustme carries Hoorse's version and build, or the beta train's with a beta number", () => {
  const stable = channelManifest(base, "trustme");
  assert.equal(stable.version, base.version);
  assert.equal(stable.build, base.build);
  const beta = channelManifest(base, "trustme", 4);
  assert.equal(beta.version, BETA_TRAIN_VERSION);
  assert.equal(beta.build, betaBuild(BETA_TRAIN_VERSION, 4));
  // Android installs over the old app only with a larger versionCode (its last build was 120).
  assert.ok(stable.build > 120 && beta.build > 120);
});

test("the files the manifests name exist, and the schemes are ones nsh accepts", () => {
  for (const name of Object.keys(CHANNELS)) {
    const manifest = channelManifest(base, name);
    const files = [manifest.icon.macos, manifest.icon.ios, manifest.icon.android.foreground, manifest.icon.android.monochrome, manifest.icon.web, manifest.ios.launchScreen.image, manifest.theme, CHANNELS[name].icons.macosMark];
    for (const file of files.filter(Boolean)) assert.ok(existsSync(app(file)), `${name}: ${file}`);
    assert.match(CHANNELS[name].scheme, /^[a-z][a-z0-9+.-]*$/);
    assert.notEqual(CHANNELS[name].scheme, base.schemes[0]);
    assert.notEqual(CHANNELS[name].androidId, base.id);
  }
  assert.equal(new Set(Object.values(CHANNELS).map((channel) => channel.androidId)).size, Object.keys(CHANNELS).length);
});

test("the data folders are the ones the app reads its channel from", () => {
  const source = readFileSync(app("src/core/native/app-channel.ts"), "utf8");
  const [, beta] = /BETA_DATA_DIR_NAME = "([^"]+)"/.exec(source) ?? [];
  assert.equal(beta, CHANNELS.beta.dataDirName);
  assert.ok(channelManifest(base, "beta").dataDir.endsWith(`/${beta}`));
  // Trustme is known at build time: the app's #trustme import resolves by the manifest's condition.
  const imports = JSON.parse(readFileSync(app("package.json"), "utf8")).imports["#trustme"];
  assert.deepEqual(Object.keys(imports), ["hoorse-trustme", "source", "default"]);
  assert.ok(CHANNELS.trustme.conditions.includes(Object.keys(imports)[0]));
  for (const target of Object.values(imports)) assert.ok(existsSync(app(target)), target);
});

test("the Mac bundle ids, and the scripts take them from here", () => {
  const macos = readFileSync(new URL("./package-macos.sh", import.meta.url), "utf8");
  const stable = /^mac_id=(com\.ragokan\.hoorse)$/m.exec(macos)?.[1];
  assert.equal(stable, "com.ragokan.hoorse");
  assert.equal(CHANNELS.beta.macosId, `${stable}.beta`);
  // Both channels go through scripts/channel.mjs: beta and Trustme are built from the same manifest generator.
  assert.match(macos, /--beta\) \[ -z "\$channel" \] \|\| usage; channel=beta/);
  assert.match(macos, /--trustme\) \[ -z "\$channel" \] \|\| usage; channel=trustme/);
  assert.match(macos, /channel\.mjs "\$channel" --get macosId/);
  const mobile = readFileSync(new URL("./package-mobile.sh", import.meta.url), "utf8");
  assert.match(mobile, /--trustme\) \[ -z "\$channel" \] \|\| usage; channel=trustme/);
  assert.match(mobile, /channel\.mjs "\$channel" --get androidId/);
  assert.match(mobile, /channel\.mjs "\$channel" --get iosId/);
  assert.match(mobile, /channel\.mjs "\$channel" nsh\.json "\$1"/);
});

test("a changed Hoorse manifest stops a channel instead of mixing identities", () => {
  for (const name of Object.keys(CHANNELS)) {
    assert.throws(() => channelManifest({ ...base, dataDir: "${homeDir}/.hoorse-nsh" }, name), /dataDir/);
    assert.throws(() => channelManifest({ ...base, window: { ...base.window, title: "Hoorse 2" } }, name), /window\.title/);
    assert.throws(() => channelManifest({ ...base, schemes: ["hoorse", "other"] }, name), /schemes/);
    assert.throws(() => channelManifest({ ...base, theme: "other.json" }, name), /theme/);
    assert.throws(() => channelManifest({ ...base, resolve: { conditions: ["hoorse-trustme"] } }, name), /no longer/);
  }
  assert.throws(() => channelManifest(base, "nope"), /no channel/);
});

test("the command line writes the manifests and answers --get", () => {
  const dir = mkdtempSync(join(tmpdir(), "channel-"));
  const out = join(dir, "nsh.json");
  execFileSync("node", [script, "beta", app("nsh.json").pathname, out, "--beta-build", "7"], { stdio: "pipe" });
  const written = JSON.parse(readFileSync(out, "utf8"));
  assert.equal(written.build, betaBuild(BETA_TRAIN_VERSION, 7));
  assert.equal(written.name, "Hoorse Beta");
  execFileSync("node", [script, "trustme", app("nsh.json").pathname, out], { stdio: "pipe" });
  assert.equal(JSON.parse(readFileSync(out, "utf8")).build, base.build);
  assert.equal(get("beta", "--get", "macosId"), "com.ragokan.hoorse.beta");
  assert.equal(get("beta", "--get", "androidId"), "com.ragokan.hoorse.beta");
  assert.equal(get("beta", "--get", "iosId"), "com.ragokan.hoorse.beta");
  assert.equal(get("beta", "--get", "build", "--beta-build", "3"), String(betaBuild(BETA_TRAIN_VERSION, 3)));
  assert.equal(get("beta", "--get", "iconMark"), "assets/images/source/hoorse-mark.svg");
  assert.equal(get("trustme", "--get", "iosId"), "com.ragokan.trustme.nsh");
  assert.equal(get("trustme", "--get", "build"), String(base.build));
  assert.equal(get("trustme", "--get", "build", "--beta-build", "2"), String(betaBuild(BETA_TRAIN_VERSION, 2)));
  assert.equal(get("trustme", "--get", "iconFill"), "#1A73E8");
  assert.throws(() => get("beta", "--get", "nope"), /--get takes/);
  assert.throws(() => get("nope", "--get", "name"), /no channel/);
});
const SERVER = {
  serverId: "srv_example",
  e2eePublicKey: "A".repeat(43),
  routes: [
    { endpoint: "trustme.example.test:443", useTls: true },
    { endpoint: "household.example.test:3739", useTls: false },
  ],
};

test("the Trustme server file is checked and written as the bundle's server module", () => {
  assert.deepEqual(trustmeServer(SERVER), SERVER);
  for (const broken of [
    { ...SERVER, serverId: "" },
    { ...SERVER, e2eePublicKey: "short" },
    { ...SERVER, routes: [] },
    { ...SERVER, routes: [{ endpoint: "no-port.example.test", useTls: true }] },
    { ...SERVER, routes: [{ endpoint: "trustme.example.test:443" }] },
  ]) {
    assert.throws(() => trustmeServer(broken), /not usable/);
  }
  const dir = mkdtempSync(join(tmpdir(), "channel-server-"));
  const file = join(dir, "server.json");
  const out = join(dir, "server.ts");
  writeFileSync(file, JSON.stringify(SERVER));
  execFileSync("node", [script, "trustme", "--write-server", out], { stdio: "pipe", env: { ...process.env, TRUSTME_SERVER_FILE: file } });
  assert.equal(readFileSync(out, "utf8"), trustmeServerModule(SERVER));
  assert.match(readFileSync(out, "utf8"), /trustme\.example\.test:443/);
  assert.throws(() => execFileSync("node", [script, "beta", "--write-server", out], { stdio: "pipe" }), /trustme channel/);
});

test("the committed server module names no server", () => {
  const committed = readFileSync(app("src/trustme/connect/server.ts"), "utf8");
  assert.match(committed, /serverId: "", e2eePublicKey: "", routes: \[\]/);
});
