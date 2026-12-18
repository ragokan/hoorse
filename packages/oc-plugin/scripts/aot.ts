// usage: bun scripts/aot.ts [--force]
// Precompile every *.schema.ts into aot/ with `ark emit`. aot/ is generated and gitignored: `bun
// install` runs this as `prepare`, and CI runs it after its scripts-free install. Nothing is written
// when the schemas and settings are unchanged, and a regeneration replaces only the files that
// differ, because OpenCode reloads the plugin whenever a file it imports changes.
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";

const root = join(import.meta.dir, "..");
const generated = join(root, "aot");
const stamp = join(generated, ".stamp");

/** Resolve a package from the plugin's root, which is also right when it is itself installed. */
const packageDir = (name: string) => dirname(Bun.resolveSync(`${name}/package.json`, root));

const sources = [
  ...new Bun.Glob("src/**/*.schema.ts").scanSync({ cwd: root }),
  "arktype.config.ts",
  "ark.json",
  "package.json",
  "tsconfig.json",
  "tsconfig.aot.json",
].sort();

function inputs() {
  const hash = new Bun.CryptoHasher("sha256");
  for (const name of [...sources, "scripts/aot.ts"])
    hash
      .update(name)
      .update("\0")
      .update(readFileSync(join(root, name)));
  for (const name of ["arktype", "@ark/aot", "@types/bun", "@types/node", "typescript-6"])
    hash.update(readFileSync(join(packageDir(name), "package.json")));
  return hash.digest("hex");
}

function emit(outDir: string) {
  const scratch = mkdtempSync(join(tmpdir(), "opencode-improved-aot-"));
  try {
    // ArkType skips precompilation under node_modules, where Bun installs git dependencies.
    const work = join(scratch, "work");
    for (const name of sources) {
      const target = join(work, name);
      mkdirSync(dirname(target), { recursive: true });
      copyFileSync(join(root, name), target);
    }
    const modules = join(work, "node_modules");
    mkdirSync(join(modules, "@ark"), { recursive: true });
    // `ark emit` reads TypeScript 6's compiler API, which TypeScript 7 lacks; `ark declare` then uses that API too (--checker tsjs):
    // its native checker needs Node's child process handles, which Bun's lack.
    for (const name of ["arktype", "@ark/aot", "typescript-6"])
      symlinkSync(packageDir(name), join(modules, name));
    const tsconfig = join(scratch, "tsconfig.json");
    writeFileSync(
      tsconfig,
      JSON.stringify({
        extends: join(work, "tsconfig.aot.json"),
        compilerOptions: {
          outDir,
          typeRoots: ["@types/node", "@types/bun"].map((name) => dirname(packageDir(name))),
        },
      }),
    );
    // Bun runs the CLI: CI's PATH has no Node.
    const run = Bun.spawnSync(
      [
        process.execPath,
        join(packageDir("arktype"), "out/cli.js"),
        "emit",
        "--declare",
        "--checker",
        "tsjs",
        "--tsconfig",
        tsconfig,
      ],
      { cwd: work, stdout: "pipe", stderr: "pipe" },
    );
    if (run.exitCode !== 0)
      throw new Error(`ark emit failed:\n${run.stdout.toString()}${run.stderr.toString()}`);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function files(dir: string): Map<string, string> {
  const found = new Map<string, string>();
  if (!existsSync(dir)) return found;
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true }))
    if (entry.isFile() && entry.name !== ".stamp") {
      const path = join(entry.parentPath, entry.name);
      found.set(relative(dir, path), readFileSync(path, "utf8"));
    }
  return found;
}

/** The stamp: the inputs' hash, then every file the run wrote, so a deleted output is noticed. */
function isCurrent(wanted: string) {
  if (!existsSync(stamp)) return false;
  const [hash, ...written] = readFileSync(stamp, "utf8").split("\n");
  return (
    hash === wanted &&
    written.length > 0 &&
    written.every((name) => existsSync(join(generated, name)))
  );
}

// A downstream installer trusts this package directly but cannot trust transitive cc-proxy by
// name. CI also installs without scripts. Run its own generator in both paths.
const ccProxy = packageDir("cc-proxy");
const dependency = Bun.spawnSync(
  [process.execPath, "--no-env-file", join(ccProxy, "scripts/aot.ts")],
  { cwd: ccProxy, stdout: "pipe", stderr: "pipe" },
);
if (dependency.exitCode !== 0)
  throw new Error(
    `cc-proxy AOT generation failed:\n${dependency.stdout.toString()}${dependency.stderr.toString()}`,
  );

const wanted = inputs();
if (isCurrent(wanted) && !process.argv.includes("--force")) {
  console.log("aot/ is current");
} else {
  const fresh = mkdtempSync(join(tmpdir(), "opencode-improved-aot-out-"));
  try {
    emit(fresh);
    const want = files(fresh);
    const have = files(generated);
    // The stamp goes first, so an interrupted run regenerates; the new one is written last.
    rmSync(stamp, { force: true });
    for (const name of have.keys()) if (!want.has(name)) rmSync(join(generated, name));
    let written = 0;
    for (const [name, text] of want)
      if (have.get(name) !== text) {
        mkdirSync(dirname(join(generated, name)), { recursive: true });
        writeFileSync(join(generated, name), text);
        written++;
      }
    writeFileSync(stamp, [wanted, ...[...want.keys()].sort()].join("\n"));
    console.log(`aot/: ${want.size} files, ${written} written`);
  } finally {
    rmSync(fresh, { recursive: true, force: true });
  }
}
