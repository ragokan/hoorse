// With no argument, build and check a release bundle for local CI.
// Pass a bundle.js path to check a release already built by a packager.
import { $ } from "bun";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkBundles } from "../../../scripts/check-arktype-bundle.ts";

async function check(bundle) {
  const { found } = checkBundles([bundle]);
  if (found.length) throw new Error(`ArkType parser or compiler in ${bundle}: ${found[0].markers.join("; ")}`);

  // NSH's sourcemap records the resolved module paths, including the AOT generation
  // if the bundler followed the symlink. Check the shipping graph, not the import text.
  const { sources } = await Bun.file(`${bundle}.map`).json();
  const protocol = new Set();
  const arkType = new Set();
  for (const source of sources) {
    const module = `/${source}`;
    const schema = module.match(/^(.*\/protocol)\/(aot\/[^/]+|dist|generated|src)\//);
    if (schema) protocol.add(`${schema[1]}/${schema[2]}`);
    const runtime = module.match(/^(.*\/node_modules\/arktype)\//);
    if (runtime) arkType.add(runtime[1]);
  }
  // Compressed text frames are inflated by hoorse-crypto (hosts/text-frames.ts): the JS inflater (protocol inflate-raw.ts,
  // whose module the sourcemap still lists) is not shipped. One of its error messages tells.
  if ((await Bun.file(bundle).text()).includes("Oversubscribed Huffman code")) throw new Error(`The JS text frame inflater is in ${bundle}`);
  const [origin] = protocol;
  if (protocol.size !== 1 || !/^(?!.*\/(?:vendor|node_modules)\/).*\/protocol\/aot\/(?:nsh|[a-f0-9]{64})$/.test(origin)) {
    throw new Error(`Expected one shared protocol AOT origin; found ${[...protocol].join(", ") || "none"}`);
  }
  if (arkType.size !== 1) {
    throw new Error(`Expected one ArkType runtime; found ${[...arkType].join(", ") || "none"}`);
  }
  console.log(`Bundle: one protocol generation (${origin}), one ArkType runtime, no parser`);
}

const path = process.argv[2];
if (path) {
  await check(path);
} else {
  const directory = mkdtempSync(join(tmpdir(), "hoorse-release-bundle-"));
  try {
    await $`nsh build --release -o ${directory}`.cwd(join(import.meta.dirname, ".."));
    await check(join(directory, "bundle.js"));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
