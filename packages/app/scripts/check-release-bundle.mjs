// With no argument, build and check a release bundle for local CI, and a Trustme bundle beside it.
// Pass a bundle.js path to check a release already built by a packager (add --trustme for a Trustme one).
import { $ } from "bun";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkBundles } from "../../../scripts/check-arktype-bundle.ts";
import { acquireManifestLock } from "../../../trustme/web/manifest-lock.mjs";

// Trustme (scripts/channel.mjs trustme) is this app built with the `hoorse-trustme` resolve condition: its code is in
// src/trustme/ behind the `#trustme` import (package.json "imports"), and every other build bundles only off.ts. A
// Hoorse bundle with a Trustme module or the marker string index.ts holds fails; a Trustme bundle without them shows
// the condition stopped working, which would leave the first check proving nothing.
const TRUSTME_MARKER = "hoorse-trustme-build";

async function check(bundle, { trustme = false } = {}) {
  const { found } = checkBundles([bundle]);
  if (found.length) throw new Error(`ArkType parser or compiler in ${bundle}: ${found[0].markers.join("; ")}`);

  // NSH's sourcemap records the resolved module paths, including the AOT generation
  // if the bundler followed the symlink. Check the shipping graph, not the import text.
  const { sources } = await Bun.file(`${bundle}.map`).json();
  const protocol = new Set();
  const arkType = new Set();
  const trustmeModules = [];
  for (const source of sources) {
    const module = `/${source}`;
    const schema = module.match(/^(.*\/protocol)\/(aot\/[^/]+|dist|generated|src)\//);
    if (schema) protocol.add(`${schema[1]}/${schema[2]}`);
    const runtime = module.match(/^(.*\/node_modules\/arktype)\//);
    if (runtime) arkType.add(runtime[1]);
    const own = module.match(/\/src\/trustme\/([^/]+)$/);
    if (own) trustmeModules.push(own[1]);
  }
  const text = await Bun.file(bundle).text();
  // Compressed text frames are inflated by hoorse-crypto (hosts/text-frames.ts): the JS inflater
  // is not shipped. One of its error messages tells.
  if (text.includes("Oversubscribed Huffman code")) throw new Error(`The JS text frame inflater is in ${bundle}`);
  const [origin] = protocol;
  if (protocol.size !== 1 || !/^(?!.*\/(?:vendor|node_modules)\/).*\/protocol\/aot\/(?:nsh|[a-f0-9]{64})$/.test(origin)) {
    throw new Error(`Expected one shared protocol AOT origin; found ${[...protocol].join(", ") || "none"}`);
  }
  if (arkType.size !== 1) {
    throw new Error(`Expected one ArkType runtime; found ${[...arkType].join(", ") || "none"}`);
  }
  const marked = text.includes(TRUSTME_MARKER);
  if (trustme) {
    if (!trustmeModules.includes("index.ts") || trustmeModules.includes("off.ts") || !marked) {
      throw new Error(`The Trustme bundle ${bundle} lacks src/trustme/index.ts or its marker (modules: ${trustmeModules.join(", ") || "none"}, marker: ${marked}); the hoorse-trustme condition no longer selects it`);
    }
  } else if (trustmeModules.some((module) => module !== "off.ts") || marked) {
    throw new Error(`Trustme code in ${bundle}: ${trustmeModules.filter((module) => module !== "off.ts").join(", ") || `the marker ${TRUSTME_MARKER}`}`);
  }
  const size = (statSync(bundle).size / 1024 / 1024).toFixed(2);
  console.log(`Bundle${trustme ? " (Trustme)" : ""}: one protocol generation (${origin}), one ArkType runtime, no parser, ${trustme ? "Trustme's module" : "no Trustme code"}, ${size} MB`);
}

/** Build the app in `appDir` into a temporary folder and check it. */
async function buildAndCheck(appDir, options) {
  const directory = mkdtempSync(join(tmpdir(), "hoorse-release-bundle-"));
  try {
    await $`nsh build --release -o ${directory}`.cwd(appDir);
    await check(join(directory, "bundle.js"), options);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

const args = process.argv.slice(2);
const path = args.find((arg) => !arg.startsWith("--"));
if (path) {
  await check(path, { trustme: args.includes("--trustme") });
} else {
  const app = join(import.meta.dirname, "..");
  // The gate runs this check beside the harness job, whose Trustme web test builds a web shell from the
  // same app folder and swaps nsh.json to the Trustme manifest too. Hold the folder's manifest lock for
  // both builds, so neither build reads the other's manifest; the Trustme build swaps the manifest and
  // puts the original back before the lock is released.
  const lock = await acquireManifestLock(app);
  try {
    await buildAndCheck(app);
    // Trustme's build: the manifest scripts/channel.mjs makes, in place of nsh.json for the build and put back on every way
    // out, as package-macos.sh --beta does (NSH reads the manifest of the app's real folder, so a folder of links won't do).
    const manifest = join(app, "nsh.json");
    const original = readFileSync(manifest);
    const restore = () => writeFileSync(manifest, original);
    const onSignal = (signal) => {
      restore();
      process.exit(signal === "SIGINT" ? 130 : 143);
    };
    process.once("SIGINT", onSignal);
    process.once("SIGTERM", onSignal);
    try {
      await $`node ${join(app, "scripts", "channel.mjs")} trustme ${manifest} ${manifest}`.quiet();
      await buildAndCheck(app, { trustme: true });
    } finally {
      restore();
      process.off("SIGINT", onSignal);
      process.off("SIGTERM", onSignal);
    }
  } finally {
    lock.release();
  }
}
