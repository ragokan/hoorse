import { mkdir, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { version } from "../package.json";
import { precompile } from "@ark/aot/unplugin";
import { checkBundles } from "./check-arktype-bundle";
import { COMPILED_EXECUTABLE_AUTOLOAD } from "./compiled-executable";
import { describeMacSignIdentity, resolveMacSignIdentity } from "./mac-sign-identity.mjs";

const targets = ["darwin-x64", "darwin-arm64"];
const requested = process.argv.slice(2);
// Local smoke tests need the release compiler/entitlements without personal signing keys.
const adHoc = requested.includes("--ad-hoc");
// Opt-in Bun 1.5 AOT target: machine code instead of the JIT, with optional trimming, hardening
// (bounds-checks) and report.
const aot = requested.includes("--aot");
const trim = requested.includes("--trim");
const explain = requested.includes("--explain");
const harden = requested.includes("--aot-harden=bounds-checks");
if (trim && !aot) throw new Error("--trim requires --aot");
if (explain && !aot) throw new Error("--explain requires --aot");
if (harden && !aot) throw new Error("--aot-harden=bounds-checks requires --aot");
const flags = new Set(["--ad-hoc", "--aot", "--trim", "--explain", "--aot-harden=bounds-checks"]);
const requestedTargets = requested.filter((arg) => !flags.has(arg));
const selected = requestedTargets.length > 0 ? requestedTargets : targets;
for (const target of selected) {
  if (!targets.includes(target)) throw new Error(`Unsupported target: ${target}`);
  if (aot && target !== `${process.platform}-${process.arch}`) {
    throw new Error(
      `AOT builds only the host platform (${process.platform}-${process.arch}): ${target}`,
    );
  }
}
const root = fileURLToPath(new URL("..", import.meta.url));

// The binaries are signed with a certificate so macOS keeps their privacy grants across updates
// (mac-sign-identity.mjs). The identifier is part of the designated requirement those
// grants are stored under: changing it resets them. Hardened runtime blocks JIT memory without
// allow-jit, and Bun then runs about seven times slower; that entitlement is the only one it needs.
const DAEMON_SIGN_IDENTIFIER = "com.ragokan.hoorse.daemon";
const DAEMON_ENTITLEMENTS = path.join(root, "scripts/daemon.entitlements.plist");
let signHash: string;
try {
  if (adHoc) {
    signHash = "-";
    console.log("ad-hoc signing (no Keychain)");
  } else {
    const identity = resolveMacSignIdentity();
    signHash = identity.hash;
    console.log(describeMacSignIdentity(identity));
  }
} catch (error) {
  console.error(`build-binaries: ${(error as Error).message}`);
  process.exit(1);
}

async function codesign(args: string[]): Promise<void> {
  const child = Bun.spawn(["codesign", ...args], { stdout: "inherit", stderr: "inherit" });
  if ((await child.exited) !== 0) throw new Error(`codesign ${args.join(" ")} failed`);
}

// Bun 1.5 compile options; @types/bun is still 1.4.4.
interface AotCompileOptions extends Bun.Build.CompileOptions {
  aot?: boolean;
  trim?: boolean;
  explain?: string[];
  aotHarden?: string[];
}

// The binary smoke test builds into its own temporary directory, never over a release build.
const outDir = path.resolve(root, process.env.HOORSE_BINARY_OUT_DIR ?? "artifacts");
await mkdir(outDir, { recursive: true });
for (const target of selected) {
  const outfile = path.join(outDir, `hoorse-${target}`);
  // Bun.build, not `bun build`: only the JS API takes ArkType's precompiler, which builds every
  // validator ahead of time (docs/protocol-validation.md#precompiling). Root ark.json holds its options.
  const compile: AotCompileOptions = {
    target: `bun-${target}` as Bun.Build.CompileTarget,
    outfile,
    execArgv: ["--disallow-code-generation-from-strings=strict"],
    ...COMPILED_EXECUTABLE_AUTOLOAD,
    ...(aot
      ? {
          aot: true,
          ...(trim ? { trim: true } : {}),
          ...(explain ? { explain: ["text"] } : {}),
          ...(harden ? { aotHarden: ["bounds-checks"] } : {}),
        }
      : {}),
  };
  const build = await Bun.build({
    entrypoints: [path.join(root, "scripts/hoorse.ts")],
    root,
    target: "bun",
    // AOT compiles to machine code and rejects bytecode; the JIT build keeps its bytecode cache.
    ...(aot ? {} : { bytecode: true }),
    // `--compile` doesn't minify in Bun 1.4.4. Identifiers stay: mangled names ruin stack frames.
    minify: { whitespace: true, syntax: true, identifiers: false },
    ...(aot ? {} : { sourcemap: "linked" as const }),
    define: { HOORSE_VERSION: JSON.stringify(process.env.HOORSE_BETA_BINARY_VERSION ?? version) },
    // "production" has the precompiler prune what nothing reads and leave out its development checks.
    conditions: ["production"],
    // AOT type-checks ArkType's transformed modules, whose virtual ~arktype/... imports its type
    // checker can't resolve. noCheck still uses the types for code generation.
    ...(aot ? { tsconfig: path.join(root, "tsconfig.aot.json") } : {}),
    // The pinned plugin exports generated validators. Include it in this build's AOT scope so
    // those modules resolve against the same ArkType runtime as Hoorse.
    plugins: [precompile.bun({ cwd: root, dependencies: { "hoorse-oc-plugin": "aot" } })],
    compile,
  });
  for (const message of build.logs) {
    if (aot && explain && message.level === "verbose") console.log(message.message);
    else console.error(message);
  }
  // The executable embeds its own compressed source map, so stack frames read source file:line
  // without the `.map` Bun also writes beside it. That file is 33 MiB and nothing reads it.
  await rm(`${outfile}.map`, { force: true });
  if (!build.success) throw new Error(`Compilation failed for ${target}`);
  const arktype = checkBundles([outfile]);
  if (arktype.found.length) {
    throw new Error(
      `${outfile} holds ArkType's parser or compiler: ${arktype.found[0]!.markers.join("; ")}`,
    );
  }
  await codesign([
    "--force",
    "--sign",
    signHash,
    // A secure timestamp keeps a Developer ID signature valid after the certificate expires. It
    // needs Apple's timestamp server; an ad-hoc signature can't have one.
    ...(adHoc ? [] : ["--timestamp"]),
    "--identifier",
    DAEMON_SIGN_IDENTIFIER,
    "--options",
    "runtime",
    "--entitlements",
    DAEMON_ENTITLEMENTS,
    outfile,
  ]);
  await codesign(["--verify", "--strict", outfile]);
}
