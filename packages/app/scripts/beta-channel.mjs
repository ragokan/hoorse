#!/usr/bin/env node
// Hoorse Beta's manifest: nsh.json with the beta's identity, made at package time. There is no second
// hand-kept nsh.json: everything but the keys below is Hoorse's, so the beta can't drift from it.
//
//   node scripts/beta-channel.mjs <nsh.json> <out nsh.json> [--beta-build N]   write the beta's manifest
//   node scripts/beta-channel.mjs --get <name|macosId|androidId|iconFill|build N>        print one value (for the package scripts)
//   node --test scripts/beta-channel.test.mjs                                    the checks of this file
//
// What differs from nsh.json:
//   name, window.title   "Hoorse Beta"
//   id                   com.ragokan.hoorse.beta (Android's applicationId); the Mac bundle id,
//                        com.ragokan.hoorse.beta, goes to `nsh package --id` as Hoorse's does
//   dataDir              ${homeDir}/Library/Application Support/Hoorse Beta: the beta's storage, settings,
//                        window state and logs are its own, so it runs beside Hoorse. src/core/native/app-channel.ts
//                        reads the channel back from this folder's name (and namespaces the Keychain by it)
//   schemes              hoorse-beta
//   icon                 assets/images/beta/: the Mac and iOS icons (the horse on azure #3B82F6; their vector
//                        masters are in assets/images/source/). Android keeps Hoorse's transparent foreground
//                        on an azure adaptive background. The Mac app also gets an Icon Composer icon in that azure and
//                        the iOS app a dark icon of its own (scripts/app-icon.mjs, run by package-macos.sh --beta and
//                        package-mobile.sh ios-device --beta): the .icns, or iOS's single image, alone is drawn black
//                        in the Dark icon style of macOS and iPadOS
//   version, build       the release train's version and 1_00_<minor>_<patch>_<NNN> with NNN the beta's
//                        number: beta 1 of 0.1.0 is 101000001, and 101000999 is left to the 0.1.0 release
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const BETA = {
  name: "Hoorse Beta",
  /** The release train the beta builds: bump with the next `beta/<version>` branch. */
  version: "0.1.0",
  macosId: "com.ragokan.hoorse.beta",
  androidId: "com.ragokan.hoorse.beta",
  /** The last part of `dataDir`; BETA_DATA_DIR_NAME in src/core/native/app-channel.ts is the same string. */
  dataDirName: "Hoorse Beta",
  scheme: "hoorse-beta",
  icons: {
    macos: "assets/images/beta/icon-macos.png",
    /** The colour of the Mac app's Icon Composer icon (scripts/app-icon.mjs): it keeps it in macOS's Dark icon style. */
    macosFill: "#3B82F6",
    androidBackground: "#3B82F6",
    ios: "assets/images/beta/icon.png",
  },
};

/** What nsh.json must say for the beta to be made from it: a changed base is an error, not a silent mismatch. */
const EXPECTED_BASE = {
  name: "Hoorse",
  id: "com.ragokan.hoorse",
  dataDir: "${homeDir}/Library/Application Support/Hoorse",
  title: "Hoorse",
  schemes: ["hoorse"],
};

/** The build number of beta `n` of `version` (0.minor.patch): 101000001 for beta 1 of 0.1.0. */
export function betaBuild(version, n) {
  const match = /^0\.(\d+)\.(\d+)$/.exec(version);
  if (!match) throw new Error(`beta-channel: version ${version} is not 0.<minor>.<patch>; extend betaBuild`);
  if (!Number.isInteger(n) || n < 1 || n > 998) {
    throw new Error(`beta-channel: the beta number must be 1..998 (999 is the release's), got ${n}`);
  }
  return 100_000_000 + Number(match[1]) * 1_000_000 + Number(match[2]) * 10_000 + n;
}

/** The beta's manifest from Hoorse's `base`; beta number `n`. */
export function betaManifest(base, n = 1) {
  const mismatch = [
    ["name", base.name, EXPECTED_BASE.name],
    ["id", base.id, EXPECTED_BASE.id],
    ["dataDir", base.dataDir, EXPECTED_BASE.dataDir],
    ["window.title", base.window?.title, EXPECTED_BASE.title],
    ["schemes", JSON.stringify(base.schemes), JSON.stringify(EXPECTED_BASE.schemes)],
  ].filter(([, got, want]) => got !== want);
  if (mismatch.length > 0 || !base.icon?.macos || !base.icon?.android?.foreground) {
    throw new Error(
      `beta-channel: nsh.json is no longer what the beta is made from (${mismatch
        .map(([key, got]) => `${key}: ${JSON.stringify(got)}`)
        .join(", ")}); update scripts/beta-channel.mjs`,
    );
  }
  const manifest = structuredClone(base);
  manifest.name = BETA.name;
  manifest.id = BETA.androidId;
  manifest.version = BETA.version;
  manifest.build = betaBuild(BETA.version, n);
  manifest.dataDir = "${homeDir}/Library/Application Support/" + BETA.dataDirName;
  manifest.window.title = BETA.name;
  manifest.schemes = [BETA.scheme];
  manifest.icon.macos = BETA.icons.macos;
  manifest.icon.android.background = BETA.icons.androidBackground;
  manifest.icon.ios = BETA.icons.ios;
  return manifest;
}

function main(argv) {
  const get = argv.indexOf("--get");
  const buildFlag = argv.indexOf("--beta-build");
  const n = buildFlag >= 0 ? Number(argv[buildFlag + 1]) : 1;
  if (get >= 0) {
    const key = argv[get + 1];
    const values = {
      name: BETA.name,
      macosId: BETA.macosId,
      androidId: BETA.androidId,
      // nsh.json's `id` is both Android's applicationId and the iOS bundle id.
      iosId: BETA.androidId,
      version: BETA.version,
      iconFill: BETA.icons.macosFill,
      build: () => betaBuild(BETA.version, n),
    };
    if (!(key in values)) throw new Error(`beta-channel: --get takes one of ${Object.keys(values).join(", ")}`);
    const value = values[key];
    console.log(typeof value === "function" ? value() : value);
    return;
  }
  const positional = argv.filter((arg, i) => !arg.startsWith("--") && argv[i - 1] !== "--beta-build");
  const [input, output] = positional;
  if (!input || !output) throw new Error("usage: beta-channel.mjs <nsh.json> <out nsh.json> [--beta-build N]");
  const manifest = betaManifest(JSON.parse(readFileSync(input, "utf8")), n);
  writeFileSync(output, `${JSON.stringify(manifest, null, 2)}\n`);
  console.error(`beta manifest: ${manifest.name} ${manifest.version} build ${manifest.build} (beta ${n}), ${manifest.id}, dataDir ${manifest.dataDir}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
