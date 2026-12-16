import { createNodeHost, Precompiler, renderDiagnostic } from "@ark/aot";
import { runtimeSpecifiers } from "@ark/aot/internal/host.js";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const protocol = fileURLToPath(new URL("../../protocol/", import.meta.url));
const config = join(protocol, "arktype.config.js");
const output = join(protocol, "aot");
const active = join(output, "nsh");
function sourceInputs() {
  return readdirSync(join(protocol, "src"), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".ts") && !/\.(?:test|d)\.ts$/.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name))
    .concat(config)
    .sort();
}

function inputDigest(inputs) {
  const hash = new Bun.CryptoHasher("sha256");
  // Bun.version is "1.5.0" for every canary; the revision (commit) is what a canary bump changes.
  hash.update(`${Bun.version}+${Bun.revision}`);
  for (const path of [
    ...inputs,
    join(protocol, "package.json"),
    fileURLToPath(new URL("../../../bun.lock", import.meta.url)),
    fileURLToPath(import.meta.url),
  ]) {
    hash.update(`\0${relative(protocol, path)}\0`);
    hash.update(readFileSync(path));
  }
  return hash.digest("hex");
}
const inputs = sourceInputs();
const digest = inputDigest(inputs);
const generation = join(output, digest);

async function build(directory) {
  // ark emit cannot use the app's lean error emitter. Keep the existing inline
  // precompiler settings and leave final tree shaking to NSH.
  const settings = {
    cwd: protocol,
    conditions: ["source", "bun"],
    config,
    inline: true,
    optimize: "speed",
    optimizeErrors: "size",
    creationChecks: "none",
    freeze: false,
    members: {
      expression: false,
      description: false,
      json: false,
      toJSON: false,
      toJsonSchema: false,
      "~standard.jsonSchema": false,
    },
  };
  const host = createNodeHost(settings);
  const compiler = new Precompiler(host, settings);
  const runtime = new Set(runtimeSpecifiers);
  const result = await Bun.build({
    entrypoints: inputs,
    root: protocol,
    outdir: directory,
    naming: "[dir]/[name].[ext]",
    target: "browser",
    plugins: [{
      name: "QuickJS protocol validators",
      setup({ onLoad, onResolve }) {
        onLoad({ filter: /\.[jt]s$/ }, ({ path }) => {
          const source = readFileSync(path, "utf8");
          const loader = path.endsWith(".ts") ? "ts" : "js";
          if (!compiler.importsArk(source, path)) return { contents: source, loader };
          const compiled = compiler.precompile(source, path);
          if (compiled.diagnostics.length)
            throw new Error(compiled.diagnostics.map(renderDiagnostic).join("\n"));
          if (Object.keys(compiled.modules).length) throw new Error(`${path} needs virtual modules`);
          return { contents: compiled.code, loader };
        });
        onResolve({ filter: /.*/ }, ({ path, importer }) => {
          if (!importer) return;
          if (runtime.has(path)) return { path: "arktype/runtime", external: true };
          if (path === "@hoorse/protocol/arktype.config") {
            // Keep the config in the generation that owns the importing validator.
            return { path: relative(dirname(importer), config), external: true };
          }
          // Each protocol module stays at the same relative path in the output tree.
          return { path, external: true };
        });
      },
    }],
  });
  if (!result.success) throw new Error("Failed to precompile the NSH protocol");
}

if (existsSync(active) && readlinkSync(active) === digest) {
  console.log("NSH protocol AOT is current");
} else {
  mkdirSync(output, { recursive: true });
  const staging = mkdtempSync(join(output, ".prepare-"));
  try {
    if (!existsSync(generation)) {
      const tree = join(staging, "tree");
      await build(tree);
      if (inputDigest(sourceInputs()) !== digest) throw new Error("Protocol build inputs changed during preparation; rerun it");
      try {
        renameSync(tree, generation);
      } catch (error) {
        // Another preparation of exactly the same inputs may have won the rename.
        if (!["EEXIST", "ENOTEMPTY"].includes(error.code) || !existsSync(generation)) throw error;
      }
    }
    const link = join(staging, "nsh");
    symlinkSync(digest, link, "dir");
    renameSync(link, active);
    console.log(`NSH protocol AOT ready (${digest.slice(0, 12)})`);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}
