// usage: bun scripts/ci-local.ts [--full|--quick] [--no-cache] [--github] [--force] [--keep] [--only <job>,...] [<commit-ish>]
//        bun scripts/ci-local.ts --jobs | --env <dir>
//
// Hoorse's CI on studio (docs/testing.md#ci): an exact commit, tested with that commit's copy of
// this script in a detached worktree, one run at a time. One install serves every job; each job
// gets a private temp directory and Hoorse home, a scrubbed environment with CI's Bun and Node,
// and a process group per step. A job is keyed by the files it reads and reuses any pass on
// its key; a rerun repeats only the failed steps of a Bun suite, and only their failed files. The
// app (packages/app, the NSH app) runs in its own job, with `nsh` and the root and app Bun installs.
//
// --quick is the default gate (jobs affected by the commit's changes); --full runs every job. Both
// reuse the content-addressed per-test result cache (scripts/test-cache.ts) and report "N run, M
// cached" with every cached file and the SHA it went green at. A release --full may accept cache
// hits: the key covers the exact NSH build (version + binary hash), target and device class,
// platform, toolchain, test and entry closures, NSH-observed bundle sources and global inputs, so
// a cached green is only reused when no input it reads changed. --no-cache forces every selected
// job and test to run (ignores job passes, the test result cache and the nsh check stage cache);
// --force ignores job-level passes only. A red on an identical key deletes that key's green and appends to
// ~/.cache/hoorse/test-results/flakes.log.

import * as fs from "node:fs";
import { homedir, hostname, userInfo } from "node:os";
import { basename, dirname, join } from "node:path";
import { DAEMON_E2E_FILES } from "../test-utils/opencode-ci";
import { CI_CACHE, cacheRoot } from "./cache-root";
import {
  HOLDER,
  PROTOCOL,
  REFUSED,
  SIGNALS,
  addRegistry,
  adoptGroups,
  clearRun,
  describe,
  forgetRuns,
  guard,
  guarded,
  openRun,
  reap,
  reapRun,
  recoverRuns,
  scaledSleep,
} from "./ci-local-guard";

import { REGISTRY, registered } from "../packages/oc-plugin/test-utils/ci-registry";
import { stagedOpenCode } from "../packages/oc-plugin/test-utils/opencode-binary";
import { privateHome } from "../packages/oc-plugin/test-utils/private-home";
import {
  DEFAULT_NODE as NODE,
  deleteStage,
  readStage,
  recordStage,
  stageCacheDir,
  stageKey,
} from "./test-cache";
import { checkRuns, covered } from "./ci-github";
import { reach } from "./ci-reach";
import { mbxCache } from "./rust-cache";
import { loadDevicesEnv } from "./devices-env";
import { MEMORY_FLOOR_GB, admit, availableGB, holdsSlot, output } from "./heavy-slots";
import { junitCauses, junitFailures, junitFiles } from "./test-reports";

// Commands are split on spaces, so these paths have none. The gate's lock, run records and trees live
// in the CI cache (docs/caching.md); builds and tools live in the shared cache.
const CACHE = CI_CACHE;
const SHARED = cacheRoot();
/** CI's verdicts and the passes its gate reuses (docs/testing.md#reuse). */
const STATE = join(homedir(), ".local/state/hoorse-ci");
const BACKGROUND_SCRIPT = "scripts/run-background.sh";
const DAY = 24 * 60 * 60 * 1000;
/** Run records, beside the lock: no run starts until an earlier one is confirmed stopped. */
const RUNS = join(CACHE, "runs");
const runTime = (now: Date) => now.toISOString().replace(/[-:.]/g, "");

export function reserveRunDirectory(dir: string, now = new Date()) {
  const runId = `${runTime(now)}-${process.pid}-${Buffer.from(crypto.getRandomValues(new Uint8Array(8))).toString("hex")}`;
  const out = join(dir, runId);
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(out);
  return out;
}

/** Bind inputs to the reserved run directory. */
export function recordRunInputs(out: string, sha: string) {
  fs.writeFileSync(join(out, "inputs.json"), JSON.stringify({ sha, runId: basename(out) }), {
    flag: "wx",
  });
}

// ---------------------------------------------------------------------------------------------
// The shared cache (docs/caching.md): CI's tools (Bun, Node and the NSH symlink).

/** CI's tools: the job PATH, and `bun run t`'s (scripts/cached.ts). */
const BUN = fs.readFileSync(new URL("./bun-version.txt", import.meta.url), "utf8").trim();
// Stable Bun releases are immutable; their zip hash is from the release's SHASUMS256.txt.
const BUN_SHA256 = "c240d7f0ccb90c263a849fcdb09b7ee62630d921348ed6aafda86b9d577bc510";
const NODE_SHA256 = "c9e1dbc748b33ed2d14f42445191ecaf14c56259c7a9a26d0042c49ec2b66428";
// Bun.Archive reads zip and Bun.file inputs from 1.5; 1.4 falls back to the system tools.
const NATIVE_ARCHIVES = Bun.semver.satisfies(Bun.version, ">=1.5.0");
// `canary` follows the moving GitHub release tag: each run resolves its current commit, checks the
// zip against the asset's SHA-256 digest in the release API, and caches the build by revision.
// The release's SHASUMS256.txt is signed by the daily release job, not by each canary upload.
const CANARY_RELEASE_URL = "https://api.github.com/repos/oven-sh/bun/releases/tags/canary";
const CANARY_ASSET = "bun-darwin-aarch64.zip";
let BUN_ID = BUN;

// rb.sh sets NSH_HOME and puts its selected nightly on PATH.
const selectedNsh = process.env.NSH_HOME ? Bun.which("nsh") : null;
export const TOOL_DIRS = {
  bun: join(SHARED, BUN === "canary" ? "tools/bun-canary" : `tools/bun-${BUN}`),
  node: join(SHARED, `tools/node-v${NODE}-darwin-arm64`),
  // The NSH toolchain the app job runs: a symlink to this machine's own install, made by
  // ensureTools() when one exists (studio and buildbox have it; laptop does not).
  nsh: selectedNsh ? dirname(selectedNsh) : join(SHARED, "tools/nsh"),
};

const remove = (path: string) => fs.rmSync(path, { recursive: true, force: true });
const list = (dir: string) => (fs.existsSync(dir) ? fs.readdirSync(dir) : []);
const sha256 = (bytes: Uint8Array) => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");

async function unpackArchive(url: string, bytes: Uint8Array, stage: string, unpack: string[]) {
  const download = join(stage, "download");
  fs.writeFileSync(download, bytes);
  if (NATIVE_ARCHIVES) {
    await new Bun.Archive(Bun.file(download)).extract(stage).catch((error: unknown) => {
      throw new Error(`cannot unpack ${url}`, { cause: error });
    });
  } else {
    const argv = unpack.map((arg) => (arg === "FILE" ? download : arg));
    if (output(argv.map((arg) => (arg === "DIR" ? stage : arg))) === undefined)
      throw new Error(`cannot unpack ${url}`);
  }
}

interface Tool {
  dir: string;
  url: string;
  sha256: string;
  unpack: string[];
  unpacked: string;
}

async function installTool(tool: Tool, root: string, log: (line: string) => void) {
  if (fs.existsSync(tool.dir)) return;
  log(`installing ${tool.url}`);
  fs.mkdirSync(root, { recursive: true });
  const stage = fs.mkdtempSync(join(root, ".stage-"));
  try {
    const bytes = new Uint8Array(await (await fetch(tool.url)).arrayBuffer());
    if (sha256(bytes) !== tool.sha256) throw new Error(`${tool.url} fails its SHA-256`);
    await unpackArchive(tool.url, bytes, stage, tool.unpack);
    fs.mkdirSync(dirname(tool.dir), { recursive: true });
    try {
      fs.renameSync(join(stage, tool.unpacked), tool.dir);
    } catch (error) {
      if (!fs.existsSync(tool.dir)) throw error;
    }
  } finally {
    remove(stage);
  }
}

interface CanaryRelease {
  url: string;
  sha256: string;
}

async function fetchCanaryRelease(): Promise<CanaryRelease> {
  const response = await fetch(CANARY_RELEASE_URL, {
    headers: {
      Accept: "application/vnd.github+json",
      ...(process.env.GITHUB_TOKEN ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {}),
    },
  });
  if (!response.ok)
    throw new Error(`cannot resolve Bun canary from ${CANARY_RELEASE_URL}: ${response.status}`);
  const release = (await response.json()) as {
    assets?: { name?: string; browser_download_url?: string; digest?: string | null }[];
  };
  const asset = release.assets?.find((entry) => entry.name === CANARY_ASSET);
  const digest = /^sha256:([0-9a-f]{64})$/.exec(asset?.digest ?? "")?.[1];
  if (!asset?.browser_download_url || !digest)
    throw new Error(`the Bun canary release has no SHA-256 digest for ${CANARY_ASSET}`);
  return { url: asset.browser_download_url, sha256: digest };
}

/** The cached canary build for this zip digest, verified by running its binary. */
function cachedCanary(root: string, digest: string) {
  const tools = join(root, "tools");
  for (const name of list(tools)) {
    if (!name.startsWith("bun-")) continue;
    const dir = join(tools, name);
    let marker = "";
    try {
      marker = fs.readFileSync(join(dir, ".zip-sha256"), "utf8").trim();
    } catch {}
    if (marker !== digest) continue;
    const id = name.slice("bun-".length);
    if (output([join(dir, "bun"), "--revision"]) === id) return { dir, id };
  }
  return undefined;
}

function placeCanaryDir(unpacked: string, dir: string, id: string) {
  if (fs.existsSync(dir)) {
    if (output([join(dir, "bun"), "--revision"]) !== id) throw new Error(`${dir} is not Bun ${id}`);
    return;
  }
  try {
    fs.renameSync(unpacked, dir);
  } catch (error) {
    if (!fs.existsSync(dir)) throw error;
  }
}

/** The current canary release, downloaded once per revision under tools/bun-<revision>. */
async function ensureCanary(root: string, log: (line: string) => void) {
  let failure: string | undefined;
  for (let attempt = 0; attempt < 2; attempt++) {
    const release = await fetchCanaryRelease();
    const cached = cachedCanary(root, release.sha256);
    if (cached) return cached;
    log(`installing ${release.url}`);
    const bytes = new Uint8Array(await (await fetch(release.url)).arrayBuffer());
    if (sha256(bytes) !== release.sha256) {
      // The release tag may have moved between its metadata and the download.
      failure = `${release.url} fails its SHA-256`;
      continue;
    }
    fs.mkdirSync(root, { recursive: true });
    const stage = fs.mkdtempSync(join(root, ".stage-"));
    try {
      await unpackArchive(release.url, bytes, stage, ["unzip", "-q", "FILE", "-d", "DIR"]);
      const unpacked = join(stage, "bun-darwin-aarch64");
      const id = output([join(unpacked, "bun"), "--revision"]);
      if (!id || !/^1\.\d+\.\d+-canary\.\d+\+[0-9a-f]+$/.test(id))
        throw new Error(`${release.url} has no canary revision (got ${id || "none"})`);
      const dir = join(root, "tools", `bun-${id}`);
      fs.mkdirSync(dirname(dir), { recursive: true });
      placeCanaryDir(unpacked, dir, id);
      fs.writeFileSync(join(dir, ".zip-sha256"), `${release.sha256}\n`);
      return { dir, id };
    } finally {
      remove(stage);
    }
  }
  throw new Error(failure ?? "cannot install the Bun canary");
}

/** CI's Bun and Node under the cache, downloaded and checked once per tool revision. */
export async function ensureTools(log = (line: string) => console.log(line)) {
  if (process.platform !== "darwin" || process.arch !== "arm64")
    throw new Error("the CI tools are macOS arm64");
  const [root, dirs] = [SHARED, TOOL_DIRS];
  let bun: { dir: string; id: string };
  if (BUN === "canary") {
    bun = await ensureCanary(root, log);
    // Keep tools/bun-canary pointing at the latest build for Trustme's refresh and --env.
    const link = join(root, "tools/bun-canary");
    const staged = join(root, "tools", `.bun-canary-${process.pid}`);
    try {
      fs.mkdirSync(dirname(link), { recursive: true });
      fs.rmSync(staged, { force: true });
      fs.symlinkSync(`bun-${bun.id}`, staged);
      fs.renameSync(staged, link);
    } catch {
      try {
        fs.rmSync(staged, { force: true });
      } catch {}
    }
  } else {
    const dir = join(root, "tools", `bun-${BUN}`);
    await installTool(
      {
        dir,
        url: `https://github.com/oven-sh/bun/releases/download/bun-v${BUN}/bun-darwin-aarch64.zip`,
        sha256: BUN_SHA256,
        unpack: ["unzip", "-q", "FILE", "-d", "DIR"],
        unpacked: "bun-darwin-aarch64",
      },
      root,
      log,
    );
    bun = { dir, id: BUN };
  }
  TOOL_DIRS.bun = bun.dir;
  BUN_ID = bun.id;
  TOOLS = `bun ${BUN_ID}, node ${NODE}, ${process.platform}-${process.arch}`;
  try {
    fs.symlinkSync("bun", join(dirs.bun, "bunx"));
  } catch {}
  await installTool(
    {
      dir: dirs.node,
      url: `https://nodejs.org/dist/v${NODE}/${basename(dirs.node)}.tar.gz`,
      sha256: NODE_SHA256,
      unpack: ["tar", "-xzf", "FILE", "-C", "DIR"],
      unpacked: basename(dirs.node),
    },
    root,
    log,
  );
  const nshBin = join(homedir(), ".nsh", "bin", "nsh");
  const link = join(dirs.nsh, "nsh");
  if (!selectedNsh && fs.existsSync(nshBin) && output([link, "--version"]) === undefined) {
    fs.mkdirSync(dirs.nsh, { recursive: true });
    // Replace atomically: a concurrent app job may be exec'ing nsh through this link.
    const staged = join(dirs.nsh, `.nsh-${process.pid}`);
    try {
      fs.rmSync(staged, { force: true });
      fs.symlinkSync(nshBin, staged);
      fs.renameSync(staged, link);
    } catch {
      try {
        fs.rmSync(staged, { force: true });
      } catch {}
    }
  }
  if (output([join(dirs.bun, "bun"), BUN === "canary" ? "--revision" : "--version"]) !== BUN_ID)
    throw new Error(`Bun ${BUN_ID} is missing`);
  if (output([join(dirs.node, "bin/node"), "--version"]) !== `v${NODE}`)
    throw new Error(`Node ${NODE} is missing`);
  return dirs;
}
/** Copies a file or directory to a path that does not exist yet, cloning on APFS. */
function clone(from: string, to: string) {
  fs.mkdirSync(dirname(to), { recursive: true });
  for (const flags of ["-cR", "-R"]) {
    const copied = Bun.spawnSync(["cp", flags, from, to], { stdout: "ignore", stderr: "ignore" });
    if (copied.exitCode === 0) return true;
    remove(to);
  }
  return false;
}

// ---------------------------------------------------------------------------------------------
// The job graph.

const DOCS = /^(docs\/|LICENSE$|[^/]+\.md$)|(^|\/)(README|AGENTS|CLAUDE)\.md$/;
/** Paths no test reads. A Markdown fixture under a package's src is a test input. */
export const isDocsOnly = (path: string) => DOCS.test(path);

/** Path prefixes a job reads and !prefixes it skips; root files and the step launcher always count. */
export type Inputs = "every file" | "code" | readonly string[];

/** Whether a job with these inputs reads the file at `path`. */
export function reads(path: string, inputs: Inputs) {
  if (inputs === "every file") return true;
  if (isDocsOnly(path)) return false;
  if (inputs === "code" || !path.includes("/") || path === BACKGROUND_SCRIPT) return true;
  const under = (p: string) => path.startsWith(p.replace(/^!/, ""));
  const skipped = inputs.some((p) => p[0] === "!" && under(p));
  return !skipped && inputs.some((p) => p[0] !== "!" && under(p));
}

/** [label, directory, CPU slots, command] */
type Step = [string, string, number, string];

export interface Job {
  name: string;
  inputs: Inputs;
  steps: Step[];
  /** Kept next to the log when the job fails. */
  artifacts?: string;
  /**
   * The paths whose change makes the default gate run it, beside the root package.json, bun.lock and
   * bunfig.toml, whose linker setting decides how native modules are installed (changesJob()); --full
   * and --only always do. Without it, the default gate includes the job.
   */
  whenChanged?: readonly string[];
  /** Its time limit, ten minutes by default. */
  minutes?: number;
  /** False: a pass on the same files proves nothing, since the verdict reads more than they hold (history, a file outside the repo). */
  reuse?: false;
  /**
   * Step labels in groups that run side by side, each group in order. Name them where the steps
   * read nothing of one another's: the lanes end with the slowest group, not the sum. A step no lane
   * names runs after all the lanes, and without `lanes` the steps run one after another. The CPU
   * slots (acquire()) still cap what runs at once.
   */
  lanes?: readonly (readonly string[])[];
}

/** Whether a commit that changed these files changes one of a job's whenChanged paths or its dependencies. */
function changesJob(job: Job, changed: readonly string[]) {
  const paths = job.whenChanged ?? [];
  const dependencies = (path: string) => ["package.json", "bun.lock", "bunfig.toml"].includes(path);
  return changed.some((path) => dependencies(path) || paths.some((p) => path.startsWith(p)));
}

// A job reads its packages, and whatever scripts/, test-utils/ or other files their code
// reaches (reach()); the gate's own script changes a job only through its definition.
/** oc-plugin, the OpenCode plugin (packages/oc-plugin): Hoorse depends on it, never the reverse. */
export const PLUGIN = "packages/oc-plugin";
// The protocol imports oc-plugin, so every package job reads it too (the app, only the part it imports: PLUGIN_FOR_APP).
const PACKAGES = ["packages/protocol/", "packages/client/", `${PLUGIN}/`];
const SERVER = [...PACKAGES, "packages/server/"];
const CLI = [...SERVER, "packages/cli/"];
/**
 * What of oc-plugin the app reads: the protocol imports eight of its exports by name (`hoorse-oc-plugin/<export>`, in
 * packages/protocol/src), and those files import nothing else of it. Two of them are schemas that scripts/aot.ts
 * compiles with the config files named here. A plugin change anywhere else leaves the app job's key, and GitHub's app
 * jobs, alone. scripts/ci-plan.test.ts fails when the protocol imports something this list does not read.
 */
// prettier-ignore
const PLUGIN_FOR_APP = ["package.json", "ark.json", "arktype.config.ts", "tsconfig", "scripts/aot.ts",
  "src/accounts/claude/ccproxy.schema.ts", "src/accounts/claude/pool-refusal.ts", "src/accounts/claude/pool-resume.ts",
  "src/board/shared.ts", "src/delegation/settlement.schema.ts", "src/opencode-version.ts", "src/shared/record.ts", "src/work/shared.ts"]
  .map((path) => `${PLUGIN}/${path}`);
const APP = ["packages/protocol/", "packages/client/", ...PLUGIN_FOR_APP, "packages/app/"];
/** What the binary smoke compiles and runs besides the CLI: build-binaries.ts spawns, never imports, them. */
// prettier-ignore
const BINARY = ["scripts/smoke-binary", "scripts/build-binaries.ts", "scripts/hoorse.ts", "scripts/daemon.entitlements.plist"];
const TEST = /\.(test|spec|e2e)\.[cm]?[jt]sx?$/;

const UNIT = "bun test --isolate --only-failures";
// smoke-binary compiles the release binary, so it runs in daemon-e2e, with the daemon's inputs.
const ROOT_SCRIPTS = `${UNIT} --parallel=3 ./test-utils/bun.test.ts ./scripts --path-ignore-patterns=scripts/smoke-binary.test.ts`;
// Files that start a daemon or an OpenCode service run in daemon-e2e. --path-ignore-patterns replaces
// packages/cli/bunfig.toml's list, so name files here, never a directory under tests/. Every CLI test
// file runs in exactly one of these steps (ci-local.test.ts).
const CLI_UNITS = `${UNIT} --parallel=3 ./src ./tests/28-client-ipc-targets.test.ts ./tests/32-daemon-set-password.test.ts ./tests/40-daemon-stale-boot-lock.test.ts ./tests/44-test-daemon-port-guard.test.ts --path-ignore-patterns=**/*.e2e.test.ts --path-ignore-patterns=**/tests/e2e/** --path-ignore-patterns=**/*.real.*`;
const CLI_DAEMON = `${UNIT} --parallel=3 ./tests/22-daemon-stop.test.ts ./tests/23-daemon-sigint.test.ts ./tests/24-daemon-stop-ownership.test.ts ./tests/25-daemon-restart.test.ts ./tests/33-daemon-stop-tree-kill.test.ts ./tests/34-daemon-status-auth.test.ts ./tests/34-daemon-stop-stale-reachable.test.ts ./tests/41-daemon-auth-command-errors.test.ts ./tests/45-test-daemon-ephemeral-port.test.ts ./tests/48-test-cleanup.test.ts ./tests/49-test-cleanup-interrupted.test.ts`;
/**
 * Server test files no CI step runs, by path in packages/server, with the reason. Every other server
 * test file runs in exactly one step (ci-local.test.ts).
 */
export const SERVER_UNRUN: Record<string, string> = {};
// --path-ignore-patterns adds to test:unit's own patterns.
const SERVER_UNITS = [
  "bun run test:unit --only-failures --parallel=3",
  ...Object.keys(SERVER_UNRUN).map((file) => `--path-ignore-patterns=${file}`),
].join(" ");
const HARNESS = `${UNIT} --parallel=3 ./test-utils/opencode-binary.test.ts ./test-utils/opencode-isolation.test.ts ./test-utils/opencode.test.ts ./test-utils/opencode-websearch.test.ts ./trustme`;
// The daemon files mostly wait on real services (0.8 cores at three at a time), so eight at a time.
const DAEMON_E2E = `${UNIT} --parallel=8 ${DAEMON_E2E_FILES.join(" ")}`;
/** Plugin test files that start OpenCode services, beside its *.e2e.test.ts files: plugin-e2e runs them. */
// prettier-ignore
const PLUGIN_SERVICE = ["src/accounts/claude/automation-native.test.ts", "src/accounts/claude/exhaustion.test.ts",
  "src/accounts/claude/models.test.ts", "src/accounts/claude/opencode.test.ts", "src/accounts/claude/websearch.test.ts",
  "src/delegation-catalog/catalog-policy.test.ts", "src/delegation-catalog/catalog.test.ts",
  "src/delegation-catalog/clients.test.ts", "src/delegation-catalog/code-mode.test.ts",
  "src/delegation-catalog/loading.test.ts", "src/delegation/cleanup.test.ts", "src/mcp/folder.test.ts",
  "src/mcp/folder-identity.test.ts", "src/skills/bundled.test.ts", "test-utils/opencode.test.ts"];
const PLUGIN_E2E_FILES = [
  ...new Bun.Glob("src/**/*.e2e.test.ts").scanSync({ cwd: join(import.meta.dir, "..", PLUGIN) }),
  ...PLUGIN_SERVICE,
].sort();
const PLUGIN_UNITS = [
  `${UNIT} --parallel=3 ./src ./scripts ./test-utils --path-ignore-patterns=**/*.e2e.test.ts`,
  ...PLUGIN_SERVICE.map((file) => `--path-ignore-patterns=${file}`),
].join(" ");
// Six workers keep about five cores busy (72 files, 354 tests: 239 s at three on an idle 12-core host,
// 141 s at six).
const PLUGIN_E2E = `${UNIT} --parallel=6 ${PLUGIN_E2E_FILES.map((file) => `./${file}`).join(" ")}`;
// The per-file durations Bun's --shard balances plugin e2e by, when other Macs take shards (ci-test-shards.ts).
const PLUGIN_TIMINGS = "ci-timings/plugin.json";
// The cores the local shard keeps busy: half the files (627 CPU-seconds in all, about 3 cores at 107 s).
const PLUGIN_SHARED_SLOTS = 3;
export const JOBS: Job[] = [
  { name: "format", inputs: "every file", steps: [["format", "", 0, "bun fmt --check"]] },
  // The pre-push scrub guard, so a leak fails the gate and not the push: it reads the commit's history and the owner's
  // private patterns, so no earlier pass counts.
  {
    name: "scrub",
    inputs: "every file",
    reuse: false,
    steps: [["scrub guard", "", 0, "sh scripts/ci-scrub.sh"]],
  },
  {
    name: "checks",
    inputs: "code",
    steps: [
      ...["typecheck", "lint", "knip"].map((s): Step => [s, "", 0, `bun run ${s}`]),
      ...["typecheck", "lint"].map((s): Step => [`plugin ${s}`, PLUGIN, 0, `bun run ${s}`]),
    ],
    // knip (17 s of the 25) reads the tree on its own; the rest are short.
    lanes: [["knip"], ["typecheck", "lint", "plugin typecheck", "plugin lint"]],
  },
  { name: "scripts", inputs: "code", steps: [["root scripts", "", 1, ROOT_SCRIPTS]] },
  {
    name: "shared-units",
    inputs: PACKAGES,
    steps: ["protocol", "client"].map((p): Step => [
      `${p} units`,
      `packages/${p}`,
      1,
      `${UNIT} --parallel=3`,
    ]),
    lanes: [["protocol units"], ["client units"]],
  },
  { name: "cli-units", inputs: CLI, steps: [["cli units", "packages/cli", 1, CLI_UNITS]] },
  {
    name: "server-units",
    inputs: SERVER,
    steps: [["server units", "packages/server", 1, SERVER_UNITS]],
  },
  {
    name: "plugin-units",
    inputs: [`${PLUGIN}/`],
    steps: [["plugin units", PLUGIN, 1, PLUGIN_UNITS]],
  },
  {
    name: "plugin-e2e",
    inputs: [`${PLUGIN}/`],
    minutes: 40,
    steps: [["plugin e2e", PLUGIN, 5, PLUGIN_E2E]],
  },
  {
    name: "harness",
    inputs: [...SERVER, "test-utils/", "trustme/"],
    steps: [
      ["harness types", "", 0, "bun check -i -p tsconfig.harness.json"],
      ["OpenCode harness", "", 1, HARNESS],
    ],
  },
  {
    name: "daemon-e2e",
    inputs: [...CLI, ...BINARY],
    steps: [
      ["daemon e2e", "packages/server", 2, DAEMON_E2E],
      ["cli daemon tests", "packages/cli", 1, CLI_DAEMON],
      // The compiled binary's own checks: embedded assets, worker runtimes and the release smoke.
      ["binary smoke", "", 2, `${UNIT} ./scripts/smoke-binary.test.ts`],
    ],
    // The daemon files listen on port 0 and keep to their own homes; the CLI tests and the smoke run
    // beside them on the ports the guard allows (44-test-daemon-port-guard.test.ts).
    lanes: [["daemon e2e"], ["cli daemon tests", "binary smoke"]],
  },
  {
    name: "app",
    inputs: APP,
    minutes: 60,
    steps: [
      ["app check", "packages/app", 1, "nsh check"],
      ["app build", "packages/app", 2, "bun scripts/check-release-bundle.mjs"],
      ["app tests", "packages/app", 4, "sh scripts/test-headless.sh"],
      // The app's script checks: node --test on scripts/*.test.mjs and package-local-test.sh.
      ["app script tests", "packages/app", 1, "sh scripts/test-scripts.sh"],
    ],
    // The sweep prepares its own protocol validators and needs neither the types `nsh check` writes nor
    // the script checks, so those two (20 s) stay out of its way. The release build rewrites the app's
    // .nsh/types, which the sweep and the check read, so it runs alone, after the lanes.
    lanes: [["app tests"], ["app check", "app script tests"]],
  },
];

/**
 * The shared Rust target key for an app checkout on this host, the same format rb.sh computes: the NSH commit
 * from `nsh --version` plus a SHA-256 of the app's relative nsh.json/nsh.lock and Cargo.toml/Cargo.lock contents
 * (up to depth 4, skipping target/, node_modules/ and .nsh/). The directory is per host and shared by mirror,
 * device/package and CI builds on that host; the NSH commit in the key keeps two NSH builds from mixing.
 */
export function cargoTargetKey(tree: string, nshVersion: string | undefined) {
  const commit = /\(([0-9a-f]{7,})/.exec(nshVersion ?? "")?.[1] ?? "global";
  const app = join(tree, "packages/app");
  const files: string[] = [];
  const names = new Set(["nsh.json", "nsh.lock", "Cargo.toml", "Cargo.lock"]);
  const walk = (dir: string, prefix: string, depth: number) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (depth + 1 < 4 && !["target", "node_modules", ".nsh"].includes(entry.name))
          walk(join(dir, entry.name), rel, depth + 1);
      } else if (entry.isFile() && names.has(entry.name)) files.push(rel);
    }
  };
  walk(app, "", 0);
  const hash = new Bun.CryptoHasher("sha256");
  for (const rel of files.sort()) {
    hash.update(`== ./${rel}\n`);
    try {
      hash.update(fs.readFileSync(join(app, rel)));
    } catch {}
  }
  return `${commit}-${hash.digest("hex")}`;
}

/** Where cargo builds on this host land: shared with rb.sh mirrors, on the devcache (HOORSE_DEVCACHE) when mounted. */
export function cargoTargetDir(tree: string, nshVersion: string | undefined) {
  const devcache = process.env.HOORSE_DEVCACHE;
  const base =
    devcache && fs.existsSync(join(devcache, "hoorse-nsh-mirrors"))
      ? join(devcache, "hoorse-nsh/cargo-target")
      : join(homedir(), ".cache/hoorse-nsh/cargo-target");
  return join(base, cargoTargetKey(tree, nshVersion));
}

// ---------------------------------------------------------------------------------------------
// Unit keys.

/** CI's tools, as keys name them; the canary revision is filled in by ensureTools(). */
let TOOLS = `bun ${BUN_ID}, node ${NODE}, ${process.platform}-${process.arch}`;
/** Jobs whose tests never boot OpenCode: the tested binary is not in their keys. */
const WITHOUT_OPENCODE = new Set(["format", "scrub", "checks", "app"]);

/**
 * What a job's key adds to the toolchain: the app's NSH build, and the SHA-256 of the AOT build of OpenCode that the
 * tests boot in place of the download (installTestOpenCode), so staging or removing it reruns what the other proved.
 */
export function keySuffix(unit: string, nshVersion: string | undefined, aot: string | undefined) {
  const parts = [
    unit === "app" ? nshVersion : undefined,
    aot && !WITHOUT_OPENCODE.has(unit) ? `opencode aot ${aot}` : undefined,
  ];
  return parts.filter(Boolean).join(", ") || undefined;
}

/** The job a unit (a job name) runs as. */
const unitOf = (unit: string) => JOBS.find((job) => job.name === unit)!;

/**
 * The compiler cache the host already uses for Rust (sccache, set in rb.sh's shell and in a login
 * shell). A job's environment is built from nothing, so without these cargo never saw the host's wrapper.
 * Whether NSH's cargo then uses it is unmeasured (docs/testing.md#the-sweeps-schedule).
 */
const COMPILER_CACHE = ["RUSTC_WRAPPER", "SCCACHE_DIR", "SCCACHE_CACHE_SIZE"] as const;
const compilerCache = (env: Record<string, string | undefined> = process.env) =>
  env.RUSTC_WRAPPER && fs.existsSync(env.RUSTC_WRAPPER)
    ? Object.fromEntries(COMPILER_CACHE.flatMap((name) => (env[name] ? [[name, env[name]!]] : [])))
    : {};

/**
 * A job's environment, built from nothing, with its Hoorse home in tmp. Every key hashes this source.
 * `bun run t` runs test files from it too.
 */
export function jobEnv(tmp: string, opencode: Record<string, string> = {}) {
  fs.mkdirSync(join(tmp, "home"), { recursive: true });
  const [user, cache, tools] = [userInfo().username, SHARED, TOOL_DIRS];
  const identity = { HOME: homedir(), USER: user, LOGNAME: user, LANG: "en_US.UTF-8", CI: "true" };
  const mbx = mbxCache(tmp);
  return {
    ...identity,
    PATH: `${mbx ? `${mbx.shim}:` : ""}${tools.bun}:${tools.node}/bin:${tools.nsh}:${homedir()}/.cargo/bin:/usr/bin:/bin:/usr/sbin:/sbin`,
    ...(selectedNsh && process.env.NSH_HOME ? { NSH_HOME: process.env.NSH_HOME } : {}),
    ...compilerCache(),
    TMPDIR: tmp,
    HOORSE_HOME: join(tmp, "home"),
    HOORSE_CACHE_DIR: cache,
    BUN_INSTALL_CACHE_DIR: join(cache, "bun-install-cache"),
    // JobRun overrides this with cargoTargetDir(tree, nsh) so the target is shared per host by NSH commit
    // and the app's Rust manifests (and never mixes NSH builds); `bun run t` keeps the shared default.
    CARGO_TARGET_DIR: join(cache, "cargo-target"),
    // The run holds a heavy slot for its steps (scripts/heavy-slots.ts).
    HOORSE_HEAVY_ADMITTED: "1",
    ...mbx?.env,
    // Passing tests print nothing.
    HOORSE_QUIET_TESTS: "1",
    ...opencode,
  };
}

/** oc-plugin's steps run under its private home, in the job's temp, with CI's Bun by default. */
export const pluginEnv = (tmp: string, bun = join(TOOL_DIRS.bun, "bun")) =>
  privateHome(join(tmp, "private"), bun);

interface KeyOptions {
  tools?: string;
  extra?: ReadonlySet<string>;
  /** Without the job's own tests: the key a test-only change keeps. */
  sources?: boolean;
}
/** A job, or an e2e spec's file and the inputs every spec shares. */
const pathOf = (entry: string) => entry.slice(entry.indexOf("\t") + 1);

/** The keys' format: a new one leaves every earlier export and pass unreachable. */
const KEYS = "keys 4";

function hashEntries(
  definition: string,
  entries: readonly string[],
  include: (path: string) => boolean,
) {
  const hash = new Bun.CryptoHasher("sha256").update(definition);
  for (const entry of entries) if (include(pathOf(entry))) hash.update(`\0${entry}`);
  return hash.digest("hex").slice(0, 32);
}

/** A unit's key from `git ls-tree -r` lines and the files its code reaches outside its paths. */
export function inputKey(unit: string, entries: readonly string[], o: KeyOptions = {}) {
  const job = unitOf(unit);
  const definition = `${KEYS}\0${o.tools ?? TOOLS}\0${JSON.stringify(job)}\0${jobEnv}`;
  return hashEntries(
    definition,
    entries,
    (path) => (reads(path, job.inputs) && !(o.sources && TEST.test(path))) || !!o.extra?.has(path),
  );
}

// ---------------------------------------------------------------------------------------------
// Entries.

const byPath = (a: string, b: string) => {
  const [x, y] = [pathOf(a), pathOf(b)];
  if (x === y) return 0;
  return x < y ? -1 : 1;
};

/** Git in cwd, whatever repository an inherited GIT_DIR (git bisect run) names. */
function runGit(cwd: string, args: string[]) {
  const env = {
    ...process.env,
    GIT_DIR: undefined,
    GIT_WORK_TREE: undefined,
    GIT_INDEX_FILE: undefined,
  };
  const result = Bun.spawnSync(["git", ...args], { cwd, env, stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0)
    throw new Error(`git ${args.join(" ")}: ${result.stderr.toString().trim()}`);
  return result.stdout.toString();
}
const nul = (text: string) => text.split("\0").filter(Boolean);

/** A commit's `git ls-tree -r` lines, in path order. */
export function commitEntries(gitDir: string, sha: string) {
  const lines = runGit(gitDir, ["--git-dir", gitDir, "ls-tree", "-r", "-z", "--full-tree", sha]);
  return nul(lines).toSorted(byPath);
}

// ---------------------------------------------------------------------------------------------
// Keys over a tree.

interface Keyer {
  /** Where the files are read: a checkout of the entries. */
  tree: string;
  entries: readonly string[];
  tools: string;
  paths: string[];
  tracked: Set<string>;
  /** What a job's or spec's code reaches outside its paths. */
  extra(unit: string): Set<string> | undefined;
  reach(seeds: readonly string[]): Set<string>;
}

export function keyer(tree: string, entries: readonly string[], tools = TOOLS): Keyer {
  const paths = entries.map(pathOf);
  const tracked = new Set(paths);
  const [refs, extras] = [new Map<string, string[]>(), new Map<string, Set<string>>()];
  const reached = (seeds: readonly string[]) => reach(tree, tracked, seeds, refs);
  const extra = (unit: string) => {
    const job = unitOf(unit);
    if (typeof job.inputs === "string") return undefined;
    if (!extras.has(unit)) {
      const seeds = paths.filter((path) => reads(path, job.inputs));
      extras.set(unit, reached(seeds));
    }
    return extras.get(unit);
  };
  return { tree, entries, tools, paths, tracked, extra, reach: reached };
}

/** A job's key. */
export function unitKey(k: Keyer, unit: string, o: { sources?: boolean; suffix?: string } = {}) {
  const tools = [k.tools, o.suffix].filter(Boolean).join(", ");
  return inputKey(unit, k.entries, { tools, extra: k.extra(unit), sources: o.sources });
}

// Sized for studio (M4 Pro, 10 performance and 4 efficiency cores, 24 GB) beside the daemon,
// OpenCode and apps its user runs; docs/testing.md#parallelism-and-caches has the measurements. A step
// holds CPU slots for the cores it was measured to keep busy, and waits while
// less memory than the floor is free. HOORSE_CI_CPU_SLOTS sizes it for another Mac.
const CPU_SLOTS = cpuSlots(process.env.HOORSE_CI_CPU_SLOTS);

export function cpuSlots(value: string | undefined): number {
  if (!value) return 12;
  const slots = Number(value);
  if (!Number.isInteger(slots) || slots < 1)
    throw new Error(
      `HOORSE_CI_CPU_SLOTS must be a positive whole number, not ${JSON.stringify(value)}`,
    );
  return slots;
}

// ---------------------------------------------------------------------------------------------
// Reuse.

interface Pass {
  sha: string;
  at: string;
  /** The run where the same unit failed on the same inputs first: a flake to fix. */
  afterFailure?: string;
}

/** Per step of a failed job, the files still to pass: [] when it passed; absent, it runs again. */
export type Steps = Record<string, string[]>;

/** Whether the run includes a job: a whenChanged job only for --full, --only or a change to its paths. */
export const selected = (job: Job, o: Run, changed: readonly string[]) =>
  !job.whenChanged || !!o.full || !!o.only?.includes(job.name) || changesJob(job, changed);

/** The selected jobs without a pass on their inputs. */
export function planGate(
  passed: (unit: string) => unknown,
  o: Run,
  changed: readonly string[] = [],
  /** Jobs GitHub passed on this commit: no run of ours, whatever --force or --no-cache say. */
  github: ReadonlyMap<string, string> = new Map(),
) {
  const fresh = (unit: string) =>
    o.force || o.noCache || !passed(unit) || JOBS.find((job) => job.name === unit)?.reuse === false;
  const wanted = (name: string) => !o.only || o.only.includes(name);
  const due = (job: Job) =>
    wanted(job.name) && selected(job, o, changed) && fresh(job.name) && !github.has(job.name);
  return { run: JOBS.filter(due) };
}

/** deferred: a whenChanged job the default gate leaves to --full, since the commit doesn't change it. */
type Status = "pass" | "fail" | "skipped" | "reused" | "deferred" | "not run";

/** A commit passes when every job passed on its inputs or was deferred; undefined while one has not run. */
export function verdict(statuses: readonly Status[]) {
  if (statuses.some((status) => status === "fail" || status === "skipped")) return "fail";
  const done = (status: Status) =>
    status === "pass" || status === "reused" || status === "deferred";
  return statuses.every(done) ? "pass" : undefined;
}

/** Bun suites rerun their failed files only, and --timings starts their slowest files first. */
const isBunSuite = (command: string) => command.startsWith("bun test ") || command === SERVER_UNITS;

/**
 * The files a failed Bun run reruns: those its JUnit report shows failing, when the report has every
 * file the run counted. Undefined reruns the whole step: a crashed worker's file has no suite.
 */
export function bunRetry(xml: string, log: string) {
  // The last count is the suite's own: a test that runs bun test itself prints one before it.
  const ran = [...Bun.stripANSI(log).matchAll(/^Ran \d+ tests? across (\d+) files?\./gm)].at(
    -1,
  )?.[1];
  const failures = junitFailures(xml);
  return ran && Number(ran) === junitFiles(xml).length && failures.length ? failures : undefined;
}

/** A Bun suite's command for some of its files: a file list replaces its path arguments. */
export const retry = (command: string, listFile: string) =>
  `${command.replaceAll(/ \.\/\S+/g, "")} --files-from=${listFile}`;

// ---------------------------------------------------------------------------------------------
// Helpers.

const time = () => new Date().toISOString().slice(11, 19);
const note = (message: string) => console.log(`[${time()}] ${message}`);
const duration = (s: number) => `${Math.floor(s / 60)}m${String(s % 60).padStart(2, "0")}s`;
function die(message: string): never {
  console.error(`ci-local: ${message}`);
  process.exit(2);
}
function sh(command: string) {
  const result = Bun.spawnSync(command.split(" "), { stdout: "pipe", stderr: "pipe" });
  return { ok: result.exitCode === 0, out: result.stdout.toString().trim() };
}
const read = (path: string) => (fs.existsSync(path) ? fs.readFileSync(path, "utf8") : undefined);
const readJson = <T>(path: string) => JSON.parse(read(path) ?? "null") as T | undefined;
const age = (path: string) => (fs.existsSync(path) ? Date.now() - fs.statSync(path).mtimeMs : 1e15);
/** Copies a file or directory over to, cloning on APFS. */
const copy = (from: string, to: string) => fs.existsSync(from) && (remove(to), clone(from, to));

/** CPU slots, first come first served. */
let freeSlots = CPU_SLOTS;
const waiting: { count: number; grant: () => void }[] = [];
async function acquire(count: number) {
  if (waiting.length || freeSlots < count)
    await new Promise<void>((grant) => waiting.push({ count, grant }));
  else freeSlots -= count;
  return () => {
    freeSlots += count;
    while (waiting.length && freeSlots >= waiting[0]!.count) {
      freeSlots -= waiting[0]!.count;
      waiting.shift()!.grant();
    }
  };
}

// ---------------------------------------------------------------------------------------------
// A job. Each step runs in its own process group under a guardian (ci-local-guard.ts); a failed
// step is recorded and the job carries on, so one run shows every red step.

interface Run {
  sha: string;
  common: string;
  keep?: boolean;
  force?: boolean;
  full?: boolean;
  /** The default gate by its explicit name: affected jobs only, with cached test results reused. */
  quick?: boolean;
  /** Ignore recorded job passes and per-file test results: every selected job and test runs. */
  noCache?: boolean;
  /** Leave the jobs GitHub's CI passed on this commit to it (ci-github.ts). */
  github?: boolean;
  only?: string[];
  /** The holder's reserved run directory name. */
  runId?: string;
  out?: string;
  /** The worktree every job runs in, and the tested OpenCode's variables. */
  tree?: string;
  nsh?: string;
  opencode?: Record<string, string>;
  /** The fd every step guardian holds open until its group is gone; the run lock waits for it. */
  join?: number;
  /** The run's record (ci-local-guard.ts) and its protocol, which hold() passes to --run. */
  record?: string;
  protocol?: number;
}

/** Run only these tests, changed since `base`: the rest passed there on the same sources. */
interface Since {
  base: string;
  files: string[];
}

/** A file that failed and then passed alone. */
interface Flake {
  step: string;
  file: string;
  reason: string;
}

class JobRun {
  failed: string[] = [];
  /** Files that failed, then passed on a second run alone: the run still passes. */
  flaky: Flake[] = [];
  /** Reruns of failed files, held until the job's lanes end so that each runs with nothing else of the job in flight. */
  later: (() => Promise<void>)[] = [];
  /** This run's Steps, for the next run on these inputs. */
  outcome: Steps = {};
  cpu = 0;
  stopped = "";
  current = "setup";
  guards = new Set<ReturnType<typeof guarded>>();
  log: number;
  env: Record<string, string>;

  constructor(
    readonly job: Job,
    readonly tmp: string,
    readonly run: Required<Run>,
    readonly registry: string,
    /** An earlier failure's Steps on the same inputs. */
    readonly prior: Steps = {},
    readonly since?: Since,
  ) {
    this.log = fs.openSync(join(run.out, `${job.name}.log`), "a");
    // Outside jobEnv (keys hash its source): where fixture launchers register detached processes.
    this.env = {
      ...jobEnv(tmp, run.opencode),
      [REGISTRY]: this.registry,
      HOORSE_CI_SHA: run.sha,
      HOORSE_CI_GIT_DIR: run.common,
      // Remote shards add their CPU-seconds here, one "host seconds" line each (ci-sweep-shards.ts recordRemoteCpu).
      HOORSE_CI_CPU_LOG: join(tmp, "remote-cpu.log"),
      CARGO_TARGET_DIR: cargoTargetDir(run.tree, run.nsh),
    };
  }

  write = (line: string) => fs.writeSync(this.log, `${line}\n`) < 0;

  flake(step: string, file: string, reason: string) {
    this.flaky.push({ step, file, reason });
    this.write(`FLAKY (passed on retry): ${file}: ${reason}`);
  }

  stop(reason: string) {
    this.stopped ||= `${reason} in ${this.current}`;
    for (const step of this.guards) void step.stdin.end();
  }

  async task(label: string, body: () => Promise<boolean> | boolean) {
    if (this.stopped) return false;
    this.current = label;
    const started = Date.now();
    this.write(`==> ${label}`);
    const done = await Promise.resolve(body()).catch((error) => this.write(String(error)));
    const ok = done && !this.stopped;
    const seconds = Math.round((Date.now() - started) / 1000);
    this.write(`<== ${label}: ${ok ? "ok" : "failed"} (${seconds} s)`);
    if (!ok && !this.stopped) this.failed.push(label);
    return ok;
  }

  step(label: string, command: string, cwd = "", slots = 0, env = {}, log = this.log) {
    return this.task(label, async () => {
      if (slots) while (!this.stopped && availableGB() < MEMORY_FLOOR_GB) await Bun.sleep(2000);
      const release = await acquire(Math.min(slots, CPU_SLOTS));
      const [argv, dir] = [this.stopped ? ["false"] : command.split(" "), join(this.run.tree, cwd)];
      const child = guarded(["/bin/sh", join(this.run.tree, BACKGROUND_SCRIPT), ...argv], {
        cwd: dir,
        env: { ...this.env, ...(cwd === PLUGIN ? pluginEnv(this.tmp) : {}), ...env },
        log,
        join: this.run.join,
      });
      this.guards.add(child);
      // The guardian exits once the step's group has stopped; its usage includes the step's.
      const code = await child.exited;
      this.cpu += Number(child.resourceUsage()?.cpuTime.total ?? 0) / 1e6;
      this.guards.delete(child);
      release();
      return code === 0 || this.write(`exit ${code}: ${command}`);
    });
  }
}

/**
 * Runs `nsh check` behind a content-addressed stage cache keyed like the test cache (the app and
 * protocol trees, global inputs, exact NSH build and toolchain). Strict: a red deletes any green
 * for the key; --no-cache bypasses the cache but still records a green / removes a red key.
 */
export async function nshCheckStep(
  j: JobRun,
  label: string,
  cwd: string,
  slots: number,
  env: Record<string, string>,
) {
  const only = j.since?.files.filter((file) => !cwd || file.startsWith(`${cwd}/`));
  if (only?.length === 0) {
    j.outcome[label] = [];
    return true;
  }
  let key: string | undefined;
  if (j.run.sha && j.run.tree) {
    try {
      key = await stageKey("nsh check", j.run.tree, { nshVersion: j.run.nsh ?? "", env: j.env });
    } catch {
      key = undefined;
    }
  }
  if (key && !j.run.noCache) {
    const cached = readStage("nsh check", key, j.env);
    if (cached) {
      j.write(`==> ${label}: cached (green at ${cached.sha} ${cached.at})`);
      j.write(`<== ${label}: ok (0 s)`);
      j.outcome[label] = [];
      return true;
    }
  }
  const started = Date.now();
  const ok = await j.step(label, "nsh check", cwd, slots, env);
  if (ok) j.outcome[label] = [];
  if (key) {
    if (ok) recordStage("nsh check", { key, sha: j.run.sha, ms: Date.now() - started }, j.env);
    else deleteStage("nsh check", key, j.env);
  }
  return ok;
}

/** What `nsh check` generates that other jobs read: knip resolves the app's `nsh` imports through them. */
const GENERATED_TYPES = ["tsconfig.json", "types"];

/**
 * The app's generated types in a fresh tree. `nsh check` writes them in about 10 s, with cargo
 * checking and describing the app's crates first; every gate waits for it. A copy kept under the app's
 * stage key (the app and protocol trees and the exact NSH build, like the check's own) restores in
 * milliseconds when none of those changed. The types hold no paths. --no-cache runs the check and
 * refreshes the copy.
 */
async function generatedTypes(j: JobRun) {
  const generated = join(j.run.tree, "packages/app/.nsh");
  let store: string | undefined;
  if (j.run.sha && j.run.tree) {
    try {
      const key = await stageKey("nsh types", j.run.tree, {
        nshVersion: j.run.nsh ?? "",
        env: j.env,
      });
      store = join(stageCacheDir(j.env), "nsh-types", key);
    } catch {}
  }
  if (
    store &&
    !j.run.noCache &&
    GENERATED_TYPES.every((name) => fs.existsSync(join(store, name)))
  ) {
    fs.mkdirSync(generated, { recursive: true });
    for (const name of GENERATED_TYPES)
      fs.cpSync(join(store, name), join(generated, name), { recursive: true });
    j.write("==> app generated types: restored from the stage cache");
    return true;
  }
  if (!(await j.step("app generated types", "nsh check", "packages/app"))) return false;
  if (store) {
    // Published whole or not at all: a reader never sees half a copy.
    const staged = `${store}.${process.pid}`;
    try {
      fs.rmSync(staged, { recursive: true, force: true });
      for (const name of GENERATED_TYPES)
        fs.cpSync(join(generated, name), join(staged, name), { recursive: true });
      fs.rmSync(store, { recursive: true, force: true });
      fs.renameSync(staged, store);
    } catch {
      fs.rmSync(staged, { recursive: true, force: true });
    }
  }
  return true;
}

/** Once per run, before the other jobs: dependencies and the tested OpenCode. */
export async function install(j: JobRun) {
  const leaks = ["claude"].filter((cli) => Bun.which(cli, { PATH: j.env.PATH }));
  const pool = "git ls-remote https://ragokan@github.com/ragokan/cc-proxy.git HEAD";
  const envFile = join(j.tmp, "opencode.env");
  const ready =
    (await j.task("runner isolation", () => !leaks.length || j.write(`on PATH: ${leaks}`))) &&
    // oc-plugin's private cc-proxy dependency authenticates through the HTTPS credential helper.
    (await j.step("cc-proxy access", pool)) &&
    (await j.step("dependencies", "bun install --frozen-lockfile")) &&
    // The app's own install, here rather than only in its job: the checks job's knip scans the
    // tree concurrently, and a half-installed packages/app reads as a workspace with unlisted
    // deps. Installed once, every job sees the same finished tree.
    (await j.step("app dependencies", "bun install --frozen-lockfile", "packages/app")) &&
    (await j.step("shared build", "bun run build:shared")) &&
    // Generate the app's `.nsh/tsconfig.json` here, before any job starts: the checks job's
    // knip resolves the app's `nsh` imports through it (without it scripts/knip.ts leaves the app
    // out, as on a host with no NSH). A cached green of the check writes no files, so this
    // restores a copy of the types instead (generatedTypes), or runs the check.
    (output([join(TOOL_DIRS.nsh, "nsh"), "--version"]) === undefined ||
      (await generatedTypes(j))) &&
    (await j.step("tested OpenCode", `bun test-utils/opencode-binary.ts --env-file ${envFile}`));
  if (!ready) return;
  // The variables opencode-binary.ts writes reach every later job.
  for (const [, name, value] of read(envFile)!.matchAll(/^(\w+)=(.*)$/gm))
    j.run.opencode[name!] = value!;
}

/** Hosts the headless sweep shards run on: HOORSE_SWEEP_HOSTS, comma-separated. Unset: none, one local sweep. */
export function sweepHosts(env: NodeJS.ProcessEnv = process.env) {
  return (env.HOORSE_SWEEP_HOSTS ?? "")
    .split(",")
    .map((host) => host.trim())
    .filter(Boolean);
}

/** Whether this CI host can shard the headless sweep across hosts through rb.sh. */
export function shardHeadlessSweep(tree: string, env: NodeJS.ProcessEnv = process.env) {
  if (env.HOORSE_CI_LOCAL_SWEEP === "1" || env.HOORSE_SWEEP_SHARDS === "1") return false;
  const rb = env.RB_SH;
  return (
    !!rb &&
    fs.existsSync(rb) &&
    sweepHosts(env).includes(hostname().split(".")[0] ?? "") &&
    fs.existsSync(join(tree, "scripts/ci-sweep-shards.ts"))
  );
}

export async function gateJob(j: JobRun) {
  const { job } = j;
  const byLabel = new Map(job.steps.map((step) => [step[0], step]));
  const lanes = job.lanes ?? [];
  await Promise.all(
    lanes.map(async (lane) => {
      for (const label of lane) await gateStep(j, byLabel.get(label)!);
    }),
  );
  for (const rerun of j.later.splice(0)) await rerun();
  const laned = new Set(lanes.flat());
  for (const step of job.steps) if (!laned.has(step[0])) await gateStep(j, step);
  for (const rerun of j.later.splice(0)) await rerun();
  if (j.failed.length && job.artifacts)
    copy(join(j.run.tree, job.artifacts), join(j.run.out, `${job.name}-artifacts`));
}

async function gateStep(j: JobRun, step: Step) {
  {
    const [label, , , command] = step;
    const passed = j.prior[label]?.length === 0;
    if (passed) j.write(`==> ${label}: passed on these inputs before`);
    if (passed) j.outcome[label] = [];
    else if (isBunSuite(command)) await bunSuite(j, step);
    else if (command === "nsh check" && step[1] === "packages/app")
      await nshCheckStep(j, label, step[1], step[2], {});
    else {
      const sweep = command === "sh scripts/test-headless.sh";
      const env = sweep
        ? {
            ...(j.tmp ? { HOORSE_SWEEP_REPORT: join(j.tmp, "sweep-report.json") } : {}),
            ...(j.run.noCache ? { HOORSE_SWEEP_NO_CACHE: "1" } : {}),
            ...(j.run.out ? { HOORSE_CI_SWEEP_LOGS: j.run.out } : {}),
          }
        : {};
      const runStep: Step =
        sweep && j.run.sha && j.run.tree && shardHeadlessSweep(j.run.tree)
          ? [label, step[1], step[2], "bun ../../scripts/ci-sweep-shards.ts"]
          : step;
      await plainStep(j, runStep, env);
    }
  }
}

/**
 * Any other step. It takes no test paths, so a narrowed run either runs it whole (a changed test
 * sits under its directory, or it has none) or leaves it out: the job passed on these sources.
 * Bun suites narrow themselves with `--changed` (bunSuite). A root-directory step's directory is
 * the whole tree.
 */
async function plainStep(
  j: JobRun,
  [label, cwd, slots, command]: Step,
  env: Record<string, string>,
) {
  const only = j.since?.files.filter((file) => !cwd || file.startsWith(`${cwd}/`));
  const ok = only?.length === 0 || (await j.step(label, command, cwd, slots, env));
  if (ok) j.outcome[label] = [];
}

/** --timings starts the slowest files first; after a failure, only the files that failed run. */
async function bunSuite(j: JobRun, [label, cwd, slots, command]: Step) {
  const slug = label.replaceAll(/\W/g, "-");
  const timings = `--timings=${STATE}/timings/${label.replaceAll(" ", "-")}.json --update-timings`;
  // Bun picks the changed tests among the files this command runs.
  const changed = j.since ? ` --changed=${j.since.base}` : "";
  const full = command.replace(/^bun (test|run test:unit)/, (bun) => `${bun} ${timings}${changed}`);
  const prior = j.prior[label];
  const log = join(j.run.out, `${j.job.name}.log`);
  // Lanes share the job's log, where one suite's "Ran N tests across M files" cannot be told from
  // another's. A suite writes to a file of its own, which joins the job's log once it ends.
  const run = async (name: string, reported: string, file: string, held = slots) => {
    const own = join(j.tmp, `${slug}-${file}.out`);
    const fd = fs.openSync(own, "a");
    const ok = await j.step(name, reported, cwd, held, {}, fd);
    fs.closeSync(fd);
    const text = read(own) ?? "";
    fs.appendFileSync(log, text);
    return { ok, text };
  };
  // Bun reads the files to run from a list, not the command line.
  const listFile = (name: string, files: readonly string[]) => {
    const path = join(j.tmp, `${slug}-${name}.files`);
    fs.writeFileSync(path, files.map((file) => `./${file}\n`).join(""));
    return path;
  };
  const junit = join(j.tmp, `${slug}.xml`);
  // The first pass of plugin e2e is shared with the other Macs that have a slot (ci-test-shards.ts); a rerun, a
  // narrowed run (the other Macs have no git history for --changed) and the failed files again run here.
  const shared = command === PLUGIN_E2E && !prior && !j.since && shardHeadlessSweep(j.run.tree);
  const sharded = shared
    ? `bun ../../scripts/ci-test-shards.ts --timings=${PLUGIN_TIMINGS} -- `
    : "";
  const reported = `${sharded}${prior ? retry(full, listFile("prior", prior)) : full} --reporter=junit --reporter-outfile=${junit}`;
  const first = await run(label, reported, "first", shared ? PLUGIN_SHARED_SLOTS : slots);
  if (first.ok) j.outcome[label] = [];
  const xml = read(junit) ?? "";
  // Only a failure, not a stop, names its files.
  const failed = j.failed.includes(label) ? bunRetry(xml, first.text) : undefined;
  if (!failed) return;
  const rerun = async () => {
    let still = failed;
    if (!j.stopped) {
      // The failed files run once more, alone: a file that passes then is a flake, not a failure.
      const [again, causes] = [join(j.tmp, `${slug}-again.xml`), junitCauses(xml)];
      const alone = command.replace(/ --parallel=\d+/, "");
      const retried = `${retry(alone, listFile("again", failed))} --reporter=junit --reporter-outfile=${again}`;
      const second = await run(`${label} (failed files again, alone)`, retried, "again");
      if (second.ok) {
        j.failed.splice(j.failed.indexOf(label), 1);
        j.outcome[label] = [];
        for (const file of failed) j.flake(label, file, causes.get(file) ?? "failed");
        return;
      }
      still = bunRetry(read(again) ?? "", second.text) ?? failed;
    }
    j.outcome[label] = still;
    j.failed[j.failed.indexOf(label)] += `: ${still.map((file) => basename(file)).join(" ")}`;
  };
  // Beside other lanes a rerun would meet the same load that failed the file.
  if (j.job.lanes?.length) j.later.push(rerun);
  else await rerun();
}

// ---------------------------------------------------------------------------------------------
// A run: `--run <options>`, started by hold() from the commit's own checkout under the lock.

interface Result {
  name: string;
  status: Status;
  notes: string;
  wall?: number;
  cpu?: number;
  /** CPU-seconds the job's shards used on the other Macs, by host. */
  remote?: Record<string, number>;
  steps?: Steps;
  sweep?: { ran: number; cached: number };
  cached?: { file: string; sha: string; at: string }[];
  flaky?: Flake[];
}
const running = new Set<JobRun>();
let watching: Promise<void> | undefined;

/** Registers, while jobs run, the process groups their steps' children lead (adoptGroups()). */
function watchGroups() {
  watching ??= (async () => {
    for (; running.size; await Bun.sleep(2000)) adoptGroups([...running].map((j) => j.registry));
    watching = undefined;
  })();
}

export async function runJob(
  run: Required<Run>,
  job: Job,
  body = gateJob,
  prior?: Steps,
  since?: Since,
) {
  // A private temp directory and Hoorse home, short enough for Unix socket names.
  const tmp = fs.mkdtempSync("/tmp/hoorse-ci.");
  // hold() removes them once the run's record is cleared: a late process can still write one.
  fs.appendFileSync(join(run.record, "temps"), `${tmp}\n`);
  const registry = addRegistry(run.record, basename(tmp));
  const j = new JobRun(job, tmp, run, registry, prior, since);
  // Ten minutes a job unless it says otherwise.
  const limit = job.minutes ?? 10;
  const [started, minutes] = [Date.now(), limit];
  note(`${job.name}: started`);
  running.add(j);
  watchGroups();
  const timer = setTimeout(() => j.stop(`timed out after ${minutes} min`), minutes * 60_000);
  await body(j).catch((error) => j.failed.push(String(error)));
  clearTimeout(timer);
  running.delete(j);
  // Before the temp directory goes: the CPU the job's shards used on the other Macs.
  const remote = remoteCpu(read(join(tmp, "remote-cpu.log")) ?? "");
  let sweep:
    | {
        ran: number;
        cached: { file: string; sha: string; at: string }[];
        flaky?: { file: string; reason: string }[];
      }
    | undefined;
  try {
    const report = read(join(tmp, "sweep-report.json"));
    if (report) sweep = JSON.parse(report);
  } catch {}
  // Nothing the job started outlives it: its guardians stopped their groups, and this stops what
  // it registered. A process of someone else's still using the temp directory is only reported.
  const o = { record: run.record, departed: true };
  const reaped = await reap(() => registered(registry), [fs.realpathSync(tmp)], o);
  for (const stranger of reaped.strangers) j.write(`left running, not the job's: ${stranger}`);
  // What is not confirmed gone stays in the run's record, for hold() and then the next run.
  const unconfirmed = describe(reaped.left).join("; ") || "its registry could not be read";
  if (!reaped.clean) j.write(`not confirmed gone: ${unconfirmed}`);
  else remove(tmp);
  const [wall, cpu] = [Math.round((Date.now() - started) / 1000), Math.round(j.cpu)];
  j.write(`${job.name}: ${cpu} CPU-seconds in ${wall} s (${(cpu / (wall || 1)).toFixed(1)} cores)`);
  if (Object.keys(remote).length) j.write(`${job.name}: on other Macs: ${JSON.stringify(remote)}`);
  fs.closeSync(j.log);
  for (const { file, reason } of sweep?.flaky ?? [])
    j.flaky.push({ step: "app tests", file, reason });
  if (j.flaky.length) {
    const [at, sha] = [new Date().toISOString(), run.sha ?? ""];
    const lines = j.flaky.map((flake) => JSON.stringify({ at, sha, job: job.name, ...flake }));
    fs.mkdirSync(STATE, { recursive: true });
    fs.appendFileSync(join(STATE, "flakes.log"), `${lines.join("\n")}\n`);
  }
  const notes = [j.stopped, ...j.failed].filter(Boolean).join("; ");
  note(`${job.name}: ${notes ? "fail" : "pass"} in ${duration(wall)}`);
  const status = notes ? "fail" : "pass";
  return {
    name: job.name,
    status,
    notes,
    wall,
    cpu,
    remote,
    steps: j.outcome,
    ...(j.flaky.length ? { flaky: j.flaky } : {}),
    ...(sweep
      ? { sweep: { ran: sweep.ran, cached: sweep.cached.length }, cached: sweep.cached }
      : {}),
  } as Result;
}

/** The files a commit changed since it left main, or since its parent when it is on main. */
function changedFiles({ sha, common }: Run) {
  const git = `git --git-dir=${common}`;
  const merged = sh(`${git} merge-base ${sha} refs/remotes/origin/main`);
  const base = merged.out !== sha ? merged.out : sh(`${git} rev-parse --verify -q ${sha}^1`).out;
  const files = base ? sh(`${git} diff --name-only --no-renames ${base} ${sha}`).out : "";
  return { base: base.slice(0, 12) || "none", files: files.split("\n").filter(Boolean) };
}

/** A job this run did not run: reused when it has a pass on these inputs. */
function notRun(name: string, pass: Pass | undefined): Result {
  if (!pass) return { name, status: "not run", notes: "" };
  const flaky = pass.afterFailure ? "; passed after a failure" : "";
  return {
    name,
    status: "reused",
    notes: `from ${pass.sha.slice(0, 12)} ${pass.at.slice(0, 16)}${flaky}`,
  };
}

/** The `host seconds` lines remote shards left (HOORSE_CI_CPU_LOG), summed by host. */
export function remoteCpu(text: string) {
  const byHost: Record<string, number> = {};
  for (const [, host, seconds] of text.matchAll(/^(\S+) ([\d.]+)$/gm))
    byHost[host!] = (byHost[host!] ?? 0) + Number(seconds);
  return byHost;
}

const line = ({ name, status, wall, cpu, notes }: Result) => {
  const [took, used] = [wall === undefined ? "-" : duration(wall), String(cpu ?? "-")];
  return `${name.padEnd(17)} ${status.padEnd(8)} ${took.padStart(7)} ${used.padStart(5)} ${notes}`.trimEnd();
};

/** CPU-seconds the gate used, here and on the other Macs. */
export function cpuTotals(rows: readonly Result[]) {
  const here = rows.reduce((total, row) => total + (row.cpu ?? 0), 0);
  const away: Record<string, number> = {};
  for (const row of rows)
    for (const [host, seconds] of Object.entries(row.remote ?? {}))
      away[host] = (away[host] ?? 0) + seconds;
  const hosts = Object.entries(away).map(([host, seconds]) => `${host} ${Math.round(seconds)}`);
  const total = here + Object.values(away).reduce((sum, seconds) => sum + seconds, 0);
  return `cpu-seconds: this Mac ${here}${hosts.length ? ` · ${hosts.join(" · ")}` : ""} · total ${Math.round(total)}`;
}

/** Writes the summary and the verdict: `result` for the default gate, `result-full` for --full. */
function summarize(run: Required<Run>, rows: Result[], base: string, ms: number, stopped: boolean) {
  const result = stopped ? undefined : verdict(rows.map((row) => row.status));
  let mode = run.full ? "full" : "default";
  if (!run.full && run.quick) mode = "quick";
  const what = `${mode}${run.only ? " --only" : ""}`;
  const cached = rows.flatMap((row) => row.cached ?? []);
  const flaky = rows.flatMap((row) =>
    (row.flaky ?? []).map(({ file, reason }) => ({ job: row.name, file, reason })),
  );
  const summary = [
    `Hoorse CI (${what}) on ${run.sha}, wall ${duration(Math.round(ms / 1000))}`,
    `run ID: ${run.runId}`,
    `changes since ${base}`,
    "",
    ...rows.map((row) => {
      const text = line(row);
      return row.sweep ? `${text} · ${row.sweep.ran} run, ${row.sweep.cached} cached` : text;
    }),
    ...(flaky.length
      ? [
          "",
          "flaky (passed on retry; ~/.local/state/hoorse-ci/flakes.log keeps them):",
          ...flaky.map(({ job, file, reason }) => `  ${job}  ${file}  ${reason}`),
        ]
      : []),
    ...(cached.length
      ? [
          "",
          "cached files (green at):",
          ...cached.map((file) => `  ${file.file}  ${file.sha}  ${file.at}`),
        ]
      : []),
    "",
    cpuTotals(rows),
    `result: ${stopped ? "interrupted" : (result ?? "incomplete")}`,
  ].join("\n");
  console.log(`\n${summary}\n\nci-local: ${join(run.out, "summary.txt")}`);
  const dir = dirname(run.out);
  fs.writeFileSync(join(run.out, "summary.txt"), summary);
  fs.writeFileSync(join(dir, "summary.txt"), summary);
  // A --full pass covers the default gate too.
  if (result) fs.writeFileSync(join(dir, run.full ? "result-full" : "result"), result);
  if (result === "pass" && run.full) fs.writeFileSync(join(dir, "result"), result);
  return result;
}

/** Logs go after 30 days (each commit's results and summary stay), and old shared cache entries. */
function prune() {
  for (const dir of fs.readdirSync(STATE).map((name) => join(STATE, name)))
    for (const name of fs.statSync(dir).isDirectory() ? fs.readdirSync(dir) : [])
      if (!/^(result|summary|commit)/.test(name) && age(join(dir, name)) > 30 * DAY)
        remove(join(dir, name));
  pruneShared();
}

const CARGO_CAP = 20 * 1024 ** 3;

/**
 * CI's shared-cache stores unused for 14 days and abandoned stages. A run prunes under the gate
 * lock, so no other run is using them.
 */
export function pruneShared(root = SHARED) {
  const old = (dir: string, days: number, name: (entry: string) => boolean = () => true) => {
    for (const entry of list(dir))
      if (name(entry) && age(join(dir, entry)) > days * DAY) remove(join(dir, entry));
  };
  const stage = (entry: string) => /^\.(stage|trash)-/.test(entry);
  old(root, 1, stage);
  old(join(root, "store"), 1, stage);
  // The shared Rust target grows with every run's own crates; past the cap it restarts cold.
  const cargo = join(root, "cargo-target");
  if (Number(output(["du", "-sk", cargo])?.split(/\s/)[0] ?? 0) * 1024 > CARGO_CAP) remove(cargo);
  for (const kind of list(join(root, "store")).filter((entry) => !entry.startsWith(".")))
    old(join(root, "store", kind), 14);
  old(join(root, "stage-results/nsh-types"), 14);
}

/** --run only under hold(): with the lock and a run record this runner's protocol writes. */
function admitted(o: Run) {
  if (o.protocol !== PROTOCOL || !o.record || !o.runId)
    die(
      `--run starts from scripts/ci-local.ts, under its lock and run record (protocol ${PROTOCOL})`,
    );
  return o as Run & { runId: string };
}

async function orchestrate(o: Run & { runId: string }) {
  const started = Date.now();
  const { runId } = o;
  const out = join(STATE, o.sha, runId);
  fs.mkdirSync(join(STATE, "timings"), { recursive: true });
  fs.writeFileSync(join(dirname(out), "commit"), o.sha);
  prune();
  await ensureTools(note).catch((error: Error) => die(error.message));
  const entries = commitEntries(o.common, o.sha);
  const tree = join(CACHE, "trees", o.sha.slice(0, 12), "gate");
  const texts = new Map<string, string>();
  const k = keyer(tree, entries, TOOLS);
  const { paths, extra } = k;
  const nshVersion = output([join(TOOL_DIRS.nsh, "nsh"), "--version"]);
  // The install step below reads the same directory: its environment has no HOORSE_TEST_OPENCODE_CACHE.
  const aot = await stagedOpenCode({ cacheRoot: join(SHARED, "opencode") }).catch((error: Error) =>
    die(error.message),
  );
  const key = (unit: string, sources = false) =>
    unitKey(k, unit, { sources, suffix: keySuffix(unit, nshVersion, aot) });
  const keyDir = (unit: string) => join(STATE, "inputs", key(unit));
  const passed = (unit: string) => readJson<Pass>(join(keyDir(unit), "pass"));
  /** A job whose sources match an earlier pass runs only the tests changed since that commit. */
  const since = (job: Job) => {
    if (o.force || o.noCache || typeof job.inputs === "string") return;
    const base = read(join(STATE, "inputs", key(job.name, true), "base"));
    const diff =
      base && base !== o.sha && sh(`git --git-dir=${o.common} diff --name-only ${base} ${o.sha}`);
    if (!diff || !diff.ok) return;
    const own = [...paths.filter((path) => reads(path, job.inputs)), ...extra(job.name)!];
    const text = (path: string) =>
      texts.get(path) ?? texts.set(path, read(join(tree, path)) ?? "").get(path)!;
    const files = diff.out.split("\n").filter((path) => reads(path, job.inputs) && TEST.test(path));
    // A test that another file names, by path or by import, is that file's input as well.
    const stems = files.map((file) => [file, basename(file).replace(/\.[^.]+$/, "")]);
    if (
      own.some((path) => stems.some(([file, stem]) => path !== file && text(path).includes(stem!)))
    )
      return;
    return { base, files: files.filter((path) => fs.existsSync(join(tree, path))) };
  };
  const changed = changedFiles(o);
  const github = o.github ? covered(checkRuns(o.common, o.sha) ?? []) : new Map<string, string>();
  if (o.github)
    note(
      github.size
        ? `GitHub passed ${[...github.keys()].join(" ")} on this commit`
        : "GitHub has no passing run of its jobs on this commit (pushed? finished? green?): the gate runs them",
    );
  const plan = planGate(passed, o, changed.files, github);
  if (plan.run.some((job) => job.name === "app") && !nshVersion)
    note("no NSH install at ~/.nsh/bin/nsh: the app job will fail");
  const run = {
    ...o,
    runId,
    out,
    tree,
    nsh: nshVersion,
    opencode: {},
  } as Required<Run>;
  const failure = (unit: string) =>
    readJson<{ run?: string; steps: Steps }>(join(keyDir(unit), "fail"));
  let interrupted = false;
  const record = (unit: string, ok: boolean, steps: Steps = {}) => {
    const [dir, failed, at] = [keyDir(unit), join(keyDir(unit), "fail"), new Date().toISOString()];
    fs.mkdirSync(dir, { recursive: true });
    // An interrupted job keeps its steps for the rerun, but no failure of its own for a flake note.
    const failedIn = interrupted ? failure(unit)?.run : out;
    // A failure on these inputs supersedes their pass: the next run runs the unit again.
    if (!ok) {
      remove(join(dir, "pass"));
      return fs.writeFileSync(failed, JSON.stringify({ run: failedIn, steps }));
    }
    const pass: Pass = { sha: o.sha, at, afterFailure: failure(unit)?.run };
    fs.writeFileSync(join(dir, "pass"), JSON.stringify(pass));
    remove(failed);
    fs.mkdirSync(join(STATE, "inputs", key(unit, true)), { recursive: true });
    fs.writeFileSync(join(STATE, "inputs", key(unit, true), "base"), o.sha);
  };
  const results = new Map<string, Result>();
  const pending: Promise<unknown>[] = [];
  const start = (job: Job, body = gateJob) => {
    // install is no gate job: it keeps no record.
    const prior = o.force || o.noCache || body !== gateJob ? undefined : failure(job.name)?.steps;
    const tests = body === gateJob && !prior ? since(job) : undefined;
    const promise = runJob(run, job, body, prior, tests).then((result) => {
      const only = tests && `changed tests since ${tests.base.slice(0, 12)}`;
      if (only) result.notes = result.notes ? `${result.notes}; ${only}` : only;
      results.set(job.name, result);
      if (job.name !== "install") record(job.name, result.status === "pass", result.steps);
      return result;
    });
    pending.push(promise);
    return promise;
  };

  const finish = () => {
    const rows = [...results.values()].filter((row) => row.name === "install");
    for (const job of JOBS) {
      const row =
        results.get(job.name) ??
        (github.has(job.name)
          ? ({
              name: job.name,
              status: "reused",
              notes: `passed on GitHub: ${github.get(job.name)}`,
            } as Result)
          : notRun(job.name, passed(job.name)));
      // A job left to --full: its pass on these inputs, if any, still shows as reused.
      const leftToFull = row.status === "not run" && !selected(job, o, changed.files);
      const why = `no change to its paths since ${changed.base}; runs under --full`;
      rows.push(leftToFull ? { name: job.name, status: "deferred", notes: why } : row);
    }
    return summarize(run, rows, changed.base, Date.now() - started, interrupted);
  };
  // hold() sends SIGTERM when the launcher has gone too.
  for (const sig of SIGNALS)
    process.on(sig, () => {
      if (interrupted) return;
      interrupted = true;
      note("interrupted; stopping the jobs");
      for (const j of running) j.stop("interrupted");
      void Promise.allSettled(pending).then(() => process.exit(finish() ?? 130));
    });

  const names = plan.run.map((job) => job.name).join(" ") || "nothing to run";
  note(`CI ${o.sha.slice(0, 12)}: ${names}; logs in ${out}`);
  // The formatter and the scrub guard need no dependencies, and one install serves every other job.
  const bare = (job: Job) => job.name === "format" || job.name === "scrub";
  for (const job of plan.run.filter(bare)) void start(job);
  const rest = plan.run.filter((job) => !bare(job));
  const setUp =
    rest.length && (await start({ name: "install", inputs: "code", steps: [] }, install));
  const installed = setUp && setUp.status === "pass";
  for (const job of rest) {
    if (!installed)
      results.set(job.name, { name: job.name, status: "skipped", notes: "install failed" });
    else void start(job);
  }
  for (let count = 0; count < pending.length; count = pending.length)
    await Promise.allSettled(pending);
  if (!interrupted) process.exit(finish() === "pass" ? 0 : 1);
}

// ---------------------------------------------------------------------------------------------
// Entry points.

async function launch(argv: string[]) {
  const only = argv.includes("--only") ? argv[argv.indexOf("--only") + 1]?.split(",") : undefined;
  const flags = new Set(argv.filter((arg) => arg.startsWith("--")));
  const targets = argv.filter((arg, i) => !arg.startsWith("--") && argv[i - 1] !== "--only");
  const known = new Set([
    "--full",
    "--quick",
    "--no-cache",
    "--github",
    "--force",
    "--keep",
    "--only",
    "--clear-run-records",
  ]);
  for (const job of JOBS) known.add(job.name);
  const unknown = [...flags, ...(only ?? []), ...targets.slice(1)].filter((arg) => !known.has(arg));
  if (unknown.length) die(`unknown: ${unknown.join(" ")} (one commit at a time)`);
  // Manual recovery: forget the records of runs whose processes could not be confirmed stopped.
  if (flags.has("--clear-run-records")) {
    for (const entry of forgetRuns(RUNS)) console.log(entry);
    process.exit(0);
  }
  const common = sh("git rev-parse --path-format=absolute --git-common-dir").out;
  // Resolved where you stand: HEAD is this worktree's.
  const sha = sh(`git rev-parse --verify --quiet ${targets[0] ?? "HEAD"}^{commit}`).out;
  if (!common || !sha) die("run this from a Hoorse checkout, on a commit it has");
  const has = (flag: string) => flags.has(flag) || undefined;
  const options: Run = {
    sha,
    common,
    only,
    keep: has("--keep"),
    force: has("--force"),
    quick: has("--quick"),
    noCache: has("--no-cache"),
    github: has("--github"),
  };
  options.full = has("--full");
  // One run at a time: lockf holds the lock while hold() lives, and hold() outlives every job of the
  // run. Its stdin is this process's lifetime, so the run stops when the launcher dies.
  fs.mkdirSync(join(CACHE, "trees"), { recursive: true });
  const gateLock = join(CACHE, "gate.lock");
  const held = [
    gateLock,
    process.execPath,
    "--no-env-file",
    import.meta.path,
    "--hold",
    JSON.stringify(options),
  ];
  const stdio: ["pipe", "inherit", "inherit"] = ["pipe", "inherit", "inherit"];
  const locked = () => Bun.spawn(["lockf", "-ks", "-t", "0", ...held], { stdio, detached: true });
  let [holder, cancelled] = [undefined as ReturnType<typeof locked> | undefined, false];
  for (const sig of SIGNALS) process.on(sig, () => void ((cancelled = true), holder?.stdin.end()));
  // lockf exits 75 (EX_TEMPFAIL), without starting hold(), while another run holds the lock. A
  // waiting lockf would start the run even after a cancel, so this polls.
  for (let tries = 0; ; tries++) {
    if (tries) await scaledSleep(2000);
    if (cancelled) process.exit(130);
    holder = locked();
    const code = await holder.exited;
    // hold() refused: an earlier run's processes are not confirmed gone. The gate is busy.
    if (code === REFUSED) process.exit(75);
    if (code !== 75) process.exit(code);
    // The run that holds the gate may be waiting for the heavy slot this process holds.
    if (holdsSlot(SHARED)) refuseWithSlot();
    if (!tries) note("waiting for the running CI");
  }
}

/**
 * Exits instead of waiting for the gate while this process holds a heavy slot: the run that holds
 * the gate takes its slot after the gate (hold()), so it may be waiting for this one.
 */
function refuseWithSlot(): never {
  console.error(
    "ci-local: another CI run holds the gate, and this process holds a heavy slot (HOORSE_HEAVY_ADMITTED, or lockf on a slot such as ~/.cache/hoorse-heavy.lock) that run may need. Waiting could deadlock: start ci-local outside the slot, or again once that run ends.",
  );
  process.exit(75);
}

/** Refuses to start beside an earlier run's processes that are not confirmed gone. */
function refuse(stuck: readonly string[]): never {
  console.error(
    "ci-local: an earlier run's processes are not confirmed gone; no run starts beside:",
  );
  for (const entry of stuck) console.error(`  ${entry}`);
  console.error(
    `ci-local: \`bun scripts/ci-local.ts --clear-run-records\` forgets them without stopping them`,
  );
  process.exit(REFUSED);
}

/**
 * `--hold`, under the run lock: settles what earlier runs left, writes this run's record, checks the
 * commit out and guards its orchestrator. It returns, and lockf releases the lock, once the
 * orchestrator and every step guardian are gone, also when the launcher (stdin) or the orchestrator
 * was killed; it clears the record only once everything the run registered is confirmed gone.
 */
async function hold(o: Run) {
  // A recovered run's temp directories go with its record; the next prune takes its tree.
  const tidy = (record: string) => {
    const temps = read(join(record, "temps"))?.split("\n") ?? [];
    for (const tmp of temps) if (tmp.startsWith("/tmp/hoorse-ci.")) remove(tmp);
  };
  const { busy, stuck } = await recoverRuns(RUNS, { tidy });
  // That run lost its lockf but goes on: the launcher waits for it as for the lock.
  if (busy) process.exit(75);
  if (stuck.length) refuse(stuck);
  const theirs = sh(`git --git-dir=${o.common} show ${o.sha}:scripts/ci-local-guard.ts`).out;
  if (!theirs.includes(`export const PROTOCOL = ${PROTOCOL};`))
    die(`${o.sha.slice(0, 12)} predates the run-record protocol: run its own scripts/ci-local.ts`);
  // The launcher's end, this stdin closing, stops the run, and a wait for a heavy slot before it.
  const stdin = Bun.stdin.stream().getReader();
  let gone = false;
  const closed = (async () => {
    while (!(await stdin.read()).done);
    gone = true;
  })();
  // The run is one heavy command in the machine-wide budget it shares with the cache wrappers
  // (docs/caching.md); its steps wait for memory and CPU slots themselves. Held until hold() exits.
  const label = `CI ${o.sha.slice(0, 12)}`;
  await admit(label, { memory: false, cancelled: () => gone }).catch(() => process.exit(130));
  const record = openRun(RUNS);
  const trees = join(CACHE, "trees");
  // Under the lock no other run uses a tree: drop all but --keep trees younger than three days.
  for (const name of fs.readdirSync(trees))
    if (age(join(trees, name, ".keep")) > 3 * DAY) remove(join(trees, name));
  sh(`git --git-dir=${o.common} worktree prune`);
  const root = join(trees, o.sha.slice(0, 12));
  if (!sh(`git --git-dir=${o.common} worktree add --detach -q ${root}/gate ${o.sha}`).ok)
    die("checkout failed");
  if (o.keep) fs.writeFileSync(join(root, ".keep"), "");
  const script = join(root, "gate/scripts/ci-local.ts");
  process.chdir(CACHE);
  // Thirty seconds to stop: the orchestrator stops its jobs (up to ten) and writes the summary.
  const stateDir = join(STATE, o.sha);
  const out = reserveRunDirectory(stateDir);
  const options = JSON.stringify({
    ...o,
    runId: basename(out),
    join: 3,
    record,
    protocol: PROTOCOL,
  });
  const code = await guard(
    [process.execPath, "--no-env-file", script, "--run", options],
    true,
    30,
    join(record, HOLDER),
    closed,
  );
  // What the run registered and a killed orchestrator left running: the lock waits until it is
  // gone. Someone else's process using the checkout or a temp directory is only reported.
  const temps = read(join(record, "temps"))?.split("\n").filter(Boolean) ?? [];
  const dirs = [join(root, "gate"), ...temps].filter((dir) => fs.existsSync(dir));
  const { left, strangers, clean } = await reapRun(
    record,
    dirs.map((dir) => fs.realpathSync(dir)),
  );
  for (const stranger of strangers)
    console.error(`ci-local: left running, not the run's: ${stranger}`);
  if (!clean) {
    // Never cleared: the next run recovers the record before it starts.
    const what = describe(left).join("; ") || "a registry or the process list could not be read";
    console.error(`ci-local: not confirmed gone, kept in ${record}: ${what}`);
    process.exit(code || 1);
  }
  for (const tmp of temps) remove(tmp);
  if (!o.keep) remove(root);
  sh(`git --git-dir=${o.common} worktree prune`);
  clearRun(record);
  recordRunInputs(out, o.sha);
  process.exit(code);
}

if (import.meta.main) {
  loadDevicesEnv();
  const [first, second] = process.argv.slice(2);
  if (first === "--run") await orchestrate(admitted(JSON.parse(second!) as Run));
  else if (first === "--hold") await hold(JSON.parse(second!) as Run);
  else if (first === "--env")
    console.log(
      Object.entries(jobEnv(second!))
        .map((entry) => entry.join("="))
        .join("\n"),
    );
  else if (first !== "--jobs") await launch(process.argv.slice(2));
  else console.log(JOBS.map((job) => job.name).join("\n"));
}
