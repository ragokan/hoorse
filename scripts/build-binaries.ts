import { mkdir, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { version } from "../package.json";
import { precompile } from "@ark/aot/unplugin";
import { launcherStamp } from "hoorse-oc-plugin/launcher-binary";
import { checkBundles, effectModules } from "./check-arktype-bundle";
import { COMPILED_EXECUTABLE_AUTOLOAD } from "./compiled-executable";
import { describeMacSignIdentity, resolveMacSignIdentity } from "./mac-sign-identity.mjs";

// Apple silicon only: Hoorse supports no Intel Macs, and Bun 1.5 compiles only the host platform.
const targets = ["darwin-arm64"];
const requested = process.argv.slice(2);
// Local smoke tests need the release compiler/entitlements without personal signing keys.
const adHoc = requested.includes("--ad-hoc");
// Bun 1.5 builds AOT by default. --jit forces a JIT build (the smoke test's baseline; Bun 1.4 can
// only build JIT). --aot makes the Bun 1.5 requirement explicit.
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
// --only=<program> (repeatable) builds just those programs: Trustme's installer builds only claude-launcher.
const only = requested
  .filter((arg) => arg.startsWith("--only="))
  .map((arg) => arg.slice("--only=".length));
const requestedTargets = requested.filter((arg) => !flags.has(arg) && !arg.startsWith("--only="));
const hostTarget = `${process.platform}-${process.arch}`;
const canAot = Bun.semver.satisfies(Bun.version, ">=1.5.0");
const selected = requestedTargets.length > 0 ? requestedTargets : targets;
if (aotFlag && !canAot) throw new Error(`--aot needs Bun 1.5 or newer; this is Bun ${Bun.version}`);
for (const target of selected) {
  if (!targets.includes(target)) throw new Error(`Unsupported target: ${target}`);
  // Bun 1.5 compiles only for the platform it runs on.
  if (canAot && target !== hostTarget) {
    throw new Error(
      `Bun ${Bun.version} builds only the host platform (${hostTarget}), not ${target}`,
    );
  }
}
const usesAot = () => !jitFlag && canAot;
// The Trustme daemon's entry awaits at the top level, which Bun 1.4's compile step rejects; it
// ships as the Bun 1.5 AOT host binary (TRUSTME-SWITCH.md).
if (trustmeFlag && !canAot) {
  throw new Error(
    `--trustme needs Bun 1.5 or newer (trustme/daemon/main.ts uses top-level await, which Bun 1.4's compile step cannot build); this is Bun ${Bun.version}`,
  );
}
if ((trimFlag || explainFlag || hardenFlag) && !usesAot()) {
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
    // The plugin's Claude launcher is spawned as its own process on every Claude launch: about 80 ms
    // of CPU as bun + source, 12 ms as AOT (scripts/bench/process-start.ts). The stamp names the source it is built from; the plugin
    // runs the launcher from source when the binary's stamp is not its checkout's (launcher-binary.ts).
    name: "claude-launcher",
    entry: "packages/oc-plugin/src/accounts/claude/launcher.ts",
    signIdentifier: "com.ragokan.hoorse.claude-launcher",
    precompile: true,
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

for (const name of only)
  if (!PROGRAMS.some((program) => program.name === name))
    throw new Error(
      `--only=${name}: no such program (${PROGRAMS.map((program) => program.name).join(", ")})`,
    );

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

type Program = (typeof PROGRAMS)[number];

function definesOf(program: Program) {
  return {
    HOORSE_VERSION: JSON.stringify(process.env.HOORSE_BETA_BINARY_VERSION ?? version),
    ...(program.name === "claude-launcher"
      ? { HOORSE_LAUNCHER_STAMP: JSON.stringify(launcherStamp()) }
      : {}),
  };
}

// The launcher bundles cc-proxy's control module, which has generated validators of its own.
function aotDependenciesOf(program: Program): Record<string, "aot"> {
  return program.name === "claude-launcher"
    ? { "hoorse-oc-plugin": "aot", "cc-proxy": "aot" }
    : { "hoorse-oc-plugin": "aot" };
}

// Only the OpenCode plugin may load effect (check-arktype-bundle.ts).
// The metafile lists every module the build bundled.
function assertNoEffect(name: string, build: Bun.BuildOutput) {
  if (!build.metafile) throw new Error(`Bun returned no metafile for ${name}`);
  const [first] = effectModules(Object.keys(build.metafile.inputs));
  if (first)
    throw new Error(`${name} bundles effect (${first}), which only the OpenCode plugin may load`);
}

async function buildProgram(program: Program, target: string) {
  const aot = usesAot();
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
    define: definesOf(program),
    // "production" has the precompiler prune what nothing reads and leave out its development checks.
    conditions: ["production"],
    // AOT type-checks ArkType's transformed modules, whose virtual ~arktype/... imports its type
    // checker can't resolve. noCheck still uses the types for code generation.
    ...(aot ? { tsconfig: path.join(root, "tsconfig.aot.json") } : {}),
    // The pinned plugin exports generated validators. Include it in this build's AOT scope so
    // those modules resolve against the same ArkType runtime as Hoorse.
    ...(program.precompile
      ? { plugins: [precompile.bun({ cwd: root, dependencies: aotDependenciesOf(program) })] }
      : {}),
    compile,
    metafile: true,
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
  assertNoEffect(program.name, build);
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
    if (only.length > 0 && !only.includes(program.name)) continue;
    if (program.name === "trustme" && !trustmeFlag && !only.includes("trustme")) continue;
    await buildProgram(program, target);
  }
}
