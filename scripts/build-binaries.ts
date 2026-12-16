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
// Bun 1.5 AOT is the default for the host target on a Bun 1.5 binary. Other targets stay JIT
// because AOT only compiles the host architecture; --jit forces JIT on the host too (the smoke
// test's baseline). --aot makes the host-only requirement explicit.
const aotFlag = requested.includes("--aot");
const jitFlag = requested.includes("--jit");
const trimFlag = requested.includes("--trim");
const explainFlag = requested.includes("--explain");
const hardenFlag = requested.includes("--aot-harden=bounds-checks");
const trustmeFlag = requested.includes("--trustme");
if (aotFlag && jitFlag) throw new Error("--aot and --jit are mutually exclusive");
const flags = new Set([
  "--ad-hoc",
  "--aot",
  "--jit",
  "--trim",
  "--explain",
  "--aot-harden=bounds-checks",
  "--trustme",
]);
const requestedTargets = requested.filter((arg) => !flags.has(arg));
const hostTarget = `${process.platform}-${process.arch}`;
const canAot = Bun.semver.satisfies(Bun.version, ">=1.5.0");
// Bun 1.5 can only compile for the host target; the darwin-x64 JIT target stays on Bun 1.4.5
// (measured: canary has no bun-darwin-x64-v1.5.0 target, and 1.4.5 JIT is smaller and starts faster).
let selected: string[];
if (requestedTargets.length > 0) selected = requestedTargets;
else selected = canAot ? [hostTarget] : targets;
if (aotFlag && !canAot) throw new Error(`--aot needs Bun 1.5 or newer; this is Bun ${Bun.version}`);
for (const target of selected) {
  if (!targets.includes(target)) throw new Error(`Unsupported target: ${target}`);
  if (aotFlag && target !== hostTarget) {
    throw new Error(`AOT builds only the host platform (${hostTarget}): ${target}`);
  }
  if (canAot && target !== hostTarget) {
    throw new Error(
      `Bun ${Bun.version} cannot build ${target}; build non-host JIT targets with Bun 1.4.5 (~/.bun/bin/bun, or ~/.bun/bin/bun-1.4.5 once the global Bun is the canary)`,
    );
  }
}
const usesAot = (target: string) => !jitFlag && (aotFlag || (target === hostTarget && canAot));
// The Trustme daemon's entry awaits at the top level, which Bun 1.4's compile step rejects; it
// ships as the Bun 1.5 AOT host binary (TRUSTME-SWITCH.md).
if (trustmeFlag && !canAot) {
  throw new Error(
    `--trustme needs Bun 1.5 or newer (trustme/daemon/main.ts uses top-level await, which Bun 1.4's compile step cannot build); this is Bun ${Bun.version}`,
  );
}
if ((trimFlag || explainFlag || hardenFlag) && !selected.some(usesAot)) {
  throw new Error(
    "--trim, --explain and --aot-harden=bounds-checks need an AOT build (Bun 1.5 on the host target, or --aot)",
  );
}
const root = fileURLToPath(new URL("..", import.meta.url));

// The binaries are signed with a certificate so macOS keeps their privacy grants across updates
// (mac-sign-identity.mjs). The identifier is part of the designated requirement those
// grants are stored under: changing it resets them. Hardened runtime blocks JIT memory without
// allow-jit, and Bun then runs about seven times slower; that entitlement is the only one it needs.
const DAEMON_ENTITLEMENTS = path.join(root, "scripts/daemon.entitlements.plist");
const PROGRAMS = [
  {
    name: "hoorse",
    entry: "scripts/hoorse.ts",
    signIdentifier: "com.ragokan.hoorse.daemon",
    precompile: true,
    unconditionalTrimOnAot: false,
  },
  {
    // The MCP supervisor is spawned as its own process by OpenCode; AOT+trim is smaller and uses
    // less idle memory than Bun JIT (bun15/aot/RESULTS.md).
    name: "mcp-supervise",
    entry: "packages/oc-plugin/src/mcp-supervise/mcp-supervise.ts",
    signIdentifier: "com.ragokan.hoorse.mcp-supervise",
    precompile: false,
    unconditionalTrimOnAot: true,
  },
  {
    name: "trustme",
    entry: "trustme/daemon/main.ts",
    signIdentifier: "com.ragokan.trustme.daemon",
    precompile: true,
    unconditionalTrimOnAot: false,
  },
] as const;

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

async function buildProgram(program: (typeof PROGRAMS)[number], target: string) {
  const aot = usesAot(target);
  const trim = aot && (trimFlag || program.unconditionalTrimOnAot);
  const outfile = path.join(outDir, `${program.name}-${target}`);
  const compile: AotCompileOptions = {
    target: `bun-${target}` as Bun.Build.CompileTarget,
    outfile,
    execArgv: ["--disallow-code-generation-from-strings=strict"],
    ...COMPILED_EXECUTABLE_AUTOLOAD,
    ...(aot
      ? {
          aot: true,
          ...(trim ? { trim: true } : {}),
          ...(explainFlag ? { explain: ["text"] } : {}),
          // The hardened bounds-checks cost is below measurement noise (bun15/aot/RESULTS.md).
          aotHarden: ["bounds-checks"],
        }
      : {}),
  };
  // Bun.build, not `bun build`: only the JS API takes ArkType's precompiler, which builds every
  // validator ahead of time (docs/protocol-validation.md#precompiling). Root ark.json holds its options.
  const build = await Bun.build({
    entrypoints: [path.join(root, program.entry)],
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
    ...(program.precompile
      ? {
          plugins: [precompile.bun({ cwd: root, dependencies: { "hoorse-oc-plugin": "aot" } })],
        }
      : {}),
    compile,
  });
  for (const message of build.logs) {
    if (aot && explainFlag && message.level === "verbose") console.log(message.message);
    else console.error(message);
  }
  // The executable embeds its own compressed source map, so stack frames read source file:line
  // without the `.map` Bun also writes beside it. That file is 33 MiB and nothing reads it.
  await rm(`${outfile}.map`, { force: true });
  if (!build.success) throw new Error(`Compilation failed for ${program.name} (${target})`);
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
    program.signIdentifier,
    "--options",
    "runtime",
    "--entitlements",
    DAEMON_ENTITLEMENTS,
    outfile,
  ]);
  await codesign(["--verify", "--strict", outfile]);
  console.log(
    `${path.basename(outfile)}: ${aot ? `AOT${trim ? "+trim" : ""}+bounds-checks` : "JIT"} (bun ${Bun.version})`,
  );
}

for (const target of selected) {
  for (const program of PROGRAMS) {
    if (program.name === "trustme" && !trustmeFlag) continue;
    await buildProgram(program, target);
  }
}
