#!/usr/bin/env node
// The manifests of the apps made from Hoorse's code: nsh.json with a channel's identity, made at package time. There is no
// second hand-kept nsh.json: everything but the keys below is Hoorse's, so a channel can't drift from it.
//
//   node scripts/channel.mjs <channel> <nsh.json> <out nsh.json> [--beta-build N]   write the channel's manifest
//   node scripts/channel.mjs <channel> --get <key> [--beta-build N]                 print one value (for the package scripts)
//   node scripts/channel.mjs trustme --write-server <server.ts>                    write the build's Trustme server (below)
//   node --test scripts/channel.test.mjs                                            the checks of this file
//
// Channels:
//   beta      Hoorse Beta (UPDATE.md "Hoorse Beta"): always the beta train's version, build 1_00_<minor>_<patch>_<NNN>
//             with NNN the beta's number (beta 1 of 0.1.0 is 101000001; 101000999 is left to the 0.1.0 release).
//   trustme   Trustme (UPDATE.md "Trustme"): the household's app, the same commit as Hoorse with the `hoorse-trustme`
//             resolve condition, which swaps the app's `#trustme` import (package.json "imports") from its stub to
//             src/trustme/: Hoorse's and the beta's bundles hold no Trustme code. Hoorse's version and build, or the beta
//             train's with --beta-build while the household runs Trustme from the beta train.
//
// What a channel changes in nsh.json:
//   name, window.title   the channel's name
//   id                   Android's applicationId and the iOS bundle id; the Mac bundle id goes to `nsh package --id`
//   dataDir              ${homeDir}/Library/Application Support/<dataDirName>: the channel's storage, settings, window
//                        state and logs are its own, so it runs beside Hoorse. src/core/native/app-channel.ts reads the
//                        beta back from this folder's name (Trustme is known at build time, by its condition)
//   schemes              the channel's URL scheme
//   icon                 the Mac and iOS icons (their vector masters are in assets/images/source/), Android's adaptive
//                        background (and Trustme's own foreground and themed icon). The Mac app also gets an Icon
//                        Composer icon on `iconFill` and the iOS app a dark icon of its own (scripts/app-icon.mjs, run by
//                        the package scripts): the .icns, or iOS's single image, alone is drawn black in the Dark icon
//                        style of macOS and iPadOS. Trustme's PNGs are made by scripts/channel-icons.mjs
//   launch screen, theme, resolve.conditions, the local network text, Android notification resources, the web view hosts of the
//   sign-in (Cloudflare Access's and Google's sign-in pages, src/trustme/connect/access.ts SIGN_IN_HOSTS): Trustme only
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { pathToFileURL } from "node:url";

/** The release train the beta builds: bump with the next `beta/<version>` branch. */
export const BETA_TRAIN_VERSION = "0.1.2";

export const CHANNELS = {
  beta: {
    name: "Hoorse Beta",
    train: "beta",
    macosId: "com.ragokan.hoorse.beta",
    androidId: "com.ragokan.hoorse.beta",
    /** The last part of `dataDir`; BETA_DATA_DIR_NAME in src/core/native/app-channel.ts is the same string. */
    dataDirName: "Hoorse Beta",
    scheme: "hoorse-beta",
    icons: {
      macos: "assets/images/beta/icon-macos.png",
      ios: "assets/images/beta/icon.png",
      /** The colour of the Mac app's Icon Composer icon (scripts/app-icon.mjs): it keeps it in macOS's Dark icon style. */
      macosFill: "#3B82F6",
      macosMark: "assets/images/source/hoorse-mark.svg",
      androidBackground: "#3B82F6",
    },
  },
  trustme: {
    name: "Trustme",
    /** Hoorse's train unless --beta-build puts it on the beta's. */
    train: "stable",
    // The old Trustme app's id: Android installs over it when the signing certificate matches.
    macosId: "com.ragokan.trustme.nsh",
    androidId: "com.ragokan.trustme.nsh",
    dataDirName: "Trustme",
    scheme: "trustme",
    icons: {
      macos: "assets/images/trustme/icon-macos.png",
      ios: "assets/images/trustme/icon.png",
      macosFill: "#1A73E8",
      macosMark: "assets/images/source/trustme-mark.svg",
      androidForeground: "assets/images/trustme/android-icon-foreground.png",
      androidMonochrome: "assets/images/trustme/android-icon-foreground.png",
      androidBackground: "#1A73E8",
    },
    launchScreen: { background: "#FFFFFF", image: "assets/images/trustme/splash-icon-3x.png" },
    /** Written by `bun --conditions hoorse-trustme src/ui/appearance/generate-theme-json.ts`. */
    theme: "trustme-theme.json",
    conditions: ["hoorse-trustme"],
    /** Trustme's notification icon and colour (white looped t, blue): an AAR of the same resource names as Hoorse's, which the app's library list puts first. */
    libraries: ["ext/hoorse-push/android/libs/trustme-push-res.aar"],
    localNetworkUsage: "Trustme connects to your Mac on your local network.",
    /** The sign-in web view's pages besides the server (whose origin the app allows at run time): src/trustme/connect/access.ts. */
    webviewHosts: ["*.cloudflareaccess.com", "accounts.google.com", "*.google.com", "*.gstatic.com", "accounts.youtube.com"],
    /** The web shell (trustme/web/build.mjs): its own icon source and a site at the host's root, for index.html fallback at app routes. */
    web: {
      icon: "assets/images/trustme/icon.png",
      base: "/",
    },
  },
};

/** What nsh.json must say for a channel to be made from it: a changed base is an error, not a silent mismatch. */
const EXPECTED_BASE = {
  name: "Hoorse",
  id: "com.ragokan.hoorse",
  dataDir: "${homeDir}/Library/Application Support/Hoorse",
  title: "Hoorse",
  schemes: ["hoorse"],
  theme: "theme.json",
};

/** The build number of beta `n` of `version` (0.minor.patch): 101000001 for beta 1 of 0.1.0. */
export function betaBuild(version, n) {
  const match = /^0\.(\d+)\.(\d+)$/.exec(version);
  if (!match) throw new Error(`channel: version ${version} is not 0.<minor>.<patch>; extend betaBuild`);
  if (!Number.isInteger(n) || n < 1 || n > 998) {
    throw new Error(`channel: the beta number must be 1..998 (999 is the release's), got ${n}`);
  }
  return 100_000_000 + Number(match[1]) * 1_000_000 + Number(match[2]) * 10_000 + n;
}

function channelOf(name) {
  const channel = CHANNELS[name];
  if (!channel) throw new Error(`channel: no channel ${JSON.stringify(name)} (one of ${Object.keys(CHANNELS).join(", ")})`);
  return channel;
}

/** The version and build of `name` from Hoorse's `base`: the beta train's for beta `n`, else Hoorse's own. */
export function channelVersion(base, name, n) {
  const channel = channelOf(name);
  if (channel.train === "beta" || n !== undefined) {
    return { version: BETA_TRAIN_VERSION, build: betaBuild(BETA_TRAIN_VERSION, n ?? 1) };
  }
  return { version: base.version, build: base.build };
}

/** Channel `name`'s manifest from Hoorse's `base`; `n` is the beta number (Trustme: undefined for Hoorse's train). */
export function channelManifest(base, name, n) {
  const channel = channelOf(name);
  const mismatch = [
    ["name", base.name, EXPECTED_BASE.name],
    ["id", base.id, EXPECTED_BASE.id],
    ["dataDir", base.dataDir, EXPECTED_BASE.dataDir],
    ["window.title", base.window?.title, EXPECTED_BASE.title],
    ["schemes", JSON.stringify(base.schemes), JSON.stringify(EXPECTED_BASE.schemes)],
    ["theme", base.theme, EXPECTED_BASE.theme],
  ].filter(([, got, want]) => got !== want);
  const shape = base.icon?.macos && base.icon?.android?.foreground && base.ios?.launchScreen && base.android?.launchScreen;
  if (mismatch.length > 0 || !shape || base.resolve?.conditions?.includes("hoorse-trustme")) {
    throw new Error(
      `channel: nsh.json is no longer what the channels are made from (${mismatch
        .map(([key, got]) => `${key}: ${JSON.stringify(got)}`)
        .join(", ")}); update scripts/channel.mjs`,
    );
  }
  const manifest = structuredClone(base);
  const { version, build } = channelVersion(base, name, n);
  manifest.name = channel.name;
  manifest.id = channel.androidId;
  manifest.version = version;
  manifest.build = build;
  manifest.dataDir = "${homeDir}/Library/Application Support/" + channel.dataDirName;
  manifest.window.title = channel.name;
  manifest.schemes = [channel.scheme];
  manifest.icon.macos = channel.icons.macos;
  manifest.icon.ios = channel.icons.ios;
  manifest.icon.android.background = channel.icons.androidBackground;
  if (channel.icons.androidForeground) manifest.icon.android.foreground = channel.icons.androidForeground;
  if (channel.icons.androidMonochrome) manifest.icon.android.monochrome = channel.icons.androidMonochrome;
  if (channel.launchScreen) {
    manifest.ios.launchScreen = { ...channel.launchScreen };
    manifest.android.launchScreen = { ...channel.launchScreen };
  }
  if (channel.theme) manifest.theme = channel.theme;
  if (channel.conditions) manifest.resolve.conditions = [...manifest.resolve.conditions, ...channel.conditions];
  if (channel.localNetworkUsage) manifest.ios.infoPlist.NSLocalNetworkUsageDescription = channel.localNetworkUsage;
  if (channel.webviewHosts) {
    const webview = manifest.capabilities.webview;
    manifest.capabilities.webview = { ...webview, hosts: [...(webview?.hosts ?? []), ...channel.webviewHosts] };
  }
  if (channel.manifestPlaceholders) {
    manifest.android = {
      ...manifest.android,
      manifestPlaceholders: { ...(manifest.android?.manifestPlaceholders ?? {}), ...channel.manifestPlaceholders },
    };
  }
  if (channel.libraries) {
    manifest.android = { ...manifest.android, libraries: [...channel.libraries, ...(manifest.android?.libraries ?? [])] };
  }
  if (channel.web) {
    if (channel.web.icon) manifest.icon.web = channel.web.icon;
    manifest.web = { ...(manifest.web ?? {}), base: channel.web.base };
  }
  return manifest;
}

/** A daemon public key as its pairing payload and `server_info` carry it: 32 bytes, base64url without padding. */
const SERVER_KEY = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;

/**
 * The Trustme server of a build, from the host-only JSON file TRUSTME_SERVER_FILE names (never in the repo):
 * `{ "serverId": string, "e2eePublicKey": string, "routes": [{ "endpoint": "host:port", "useTls": boolean }] }`, routes in the order
 * the app dials them. Throws on anything the app could not dial.
 */
export function trustmeServer(value) {
  const fail = (why) => {
    throw new Error(`channel: the Trustme server file is not usable: ${why}`);
  };
  if (!value || typeof value !== "object") fail("not an object");
  const { serverId, e2eePublicKey, routes } = value;
  if (typeof serverId !== "string" || !serverId) fail("serverId");
  if (typeof e2eePublicKey !== "string" || !SERVER_KEY.test(e2eePublicKey)) fail("e2eePublicKey");
  if (!Array.isArray(routes) || routes.length === 0) fail("routes");
  return {
    serverId,
    e2eePublicKey,
    routes: routes.map((route, index) => {
      if (!route || typeof route.endpoint !== "string" || !/^[^\s/:]+:\d{1,5}$/.test(route.endpoint) || typeof route.useTls !== "boolean") {
        fail(`routes[${index}] needs "endpoint" as host:port and "useTls"`);
      }
      return { endpoint: route.endpoint, useTls: route.useTls };
    }),
  };
}

/** The source of src/trustme/connect/server.ts for `server`. */
export function trustmeServerModule(server) {
  return [
    "// The Trustme server of this build, written at packaging time by scripts/channel.mjs from the host-only file TRUSTME_SERVER_FILE.",
    'import type { TrustmeServer } from "./types";',
    "",
    `export const buildServer: TrustmeServer = ${JSON.stringify(server, null, 2)};`,
    "",
  ].join("\n");
}

const baseManifest = () => JSON.parse(readFileSync(new URL("../nsh.json", import.meta.url), "utf8"));

function main(argv) {
  const [name, ...rest] = argv;
  const channel = channelOf(name);
  const buildFlag = rest.indexOf("--beta-build");
  const n = buildFlag >= 0 ? Number(rest[buildFlag + 1]) : undefined;
  const writeServer = rest.indexOf("--write-server");
  if (writeServer >= 0) {
    if (name !== "trustme") throw new Error("channel: --write-server is for the trustme channel");
    const target = rest[writeServer + 1];
    if (!target) throw new Error("usage: channel.mjs trustme --write-server <server.ts>");
    const file = process.env.TRUSTME_SERVER_FILE;
    if (!file) {
      console.error("channel: TRUSTME_SERVER_FILE is not set; this Trustme build has no server and its sign-in screen says so");
      return;
    }
    const path = file.startsWith("~/") ? homedir() + file.slice(1) : file;
    writeFileSync(target, trustmeServerModule(trustmeServer(JSON.parse(readFileSync(path, "utf8")))));
    console.error(`trustme server: written to ${target}`);
    return;
  }
  const get = rest.indexOf("--get");
  if (get >= 0) {
    const key = rest[get + 1];
    const values = {
      name: () => channel.name,
      macosId: () => channel.macosId,
      androidId: () => channel.androidId,
      // nsh.json's `id` is both Android's applicationId and the iOS bundle id.
      iosId: () => channel.androidId,
      version: () => channelVersion(baseManifest(), name, n).version,
      build: () => channelVersion(baseManifest(), name, n).build,
      iconFill: () => channel.icons.macosFill,
      iconMark: () => channel.icons.macosMark,
    };
    if (!(key in values)) throw new Error(`channel: --get takes one of ${Object.keys(values).join(", ")}`);
    console.log(values[key]());
    return;
  }
  const positional = rest.filter((arg, i) => !arg.startsWith("--") && rest[i - 1] !== "--beta-build");
  const [input, output] = positional;
  if (!input || !output) throw new Error("usage: channel.mjs <channel> <nsh.json> <out nsh.json> [--beta-build N]");
  const manifest = channelManifest(JSON.parse(readFileSync(input, "utf8")), name, n);
  writeFileSync(output, `${JSON.stringify(manifest, null, 2)}\n`);
  const train = n === undefined && channel.train !== "beta" ? "Hoorse's train" : `beta ${n ?? 1}`;
  console.error(`${name} manifest: ${manifest.name} ${manifest.version} build ${manifest.build} (${train}), ${manifest.id}, dataDir ${manifest.dataDir}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}