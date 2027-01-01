// Content-addressed result cache for app tests (docs/testing.md#reuse; CACHE-DESIGN.md).
// Keys hash the test's Bun.build import closure, the NSH-observed bundle sources of the entries it opens, every
// global input (nsh.json/nsh.lock, theme.json, protocol AOT digest, Rust sources, harness/fixtures) and the exact
// toolchain/target. Unknown dynamic constructs fail closed: the test always runs and is never cached.

import * as fs from "node:fs";
import { hostname } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { cacheRoot } from "./cache-root.ts";

export const CACHE_VERSION = "test-cache-4";
export const DEFAULT_NODE = "26.15.1";
const EXTERNAL = [
  "nsh",
  "nsh/*",
  "react",
  "react/*",
  "websocket",
  "lucide",
  "lucide/*",
  "@opencode/client",
  "@opencode/client/*",
  "fast-png",
  "@lezer/*",
  "@noble/*",
  "hoorse-*",
  "nsh-extra",
  "node:*",
];
const UNSAFE_GLOB = /\bimport\.meta\.glob\b/;
const NON_LITERAL_IMPORT = /(?:^|[^.\w$])import\s*\(\s*(?!["'`])/;
const NON_LITERAL_REQUIRE = /(?:^|[^.\w$])require\s*\(\s*(?!\s*\))(?!["'`])/;
const URL_CALL = /\bnew URL\s*\(([^)]*)\)/g;
const posix = (path: string) => path.split(sep).join("/");
const inside = (repoRoot: string, abs: string) => {
  for (const [root, target] of [
    [repoRoot, abs],
    [repoRoot, fs.realpathSync(abs)],
  ] as const) {
    try {
      const rel = relative(fs.realpathSync(root), target);
      if (rel && !rel.startsWith("..") && !rel.startsWith(sep)) return posix(rel);
    } catch {}
  }
  return null;
};
const exists = (path: string) => {
  try {
    return fs.statSync(path).isFile();
  } catch {
    return false;
  }
};

const sha256 = (data: string | Uint8Array) =>
  new Bun.CryptoHasher("sha256").update(data).digest("hex");

/** The workspace's own version: a manifest's `version` (and bun.lock's per workspace), the `@hoorse/*` pins and nsh.json's `build`. */
const OWN_VERSION: Record<string, RegExp | undefined> = {
  "package.json": /^( {2}"version": | {4}"@hoorse\/[\w-]+": )"\d+\.\d+\.\d+"/gm,
  "bun.lock": /^( {6}"version": | {8}"@hoorse\/[\w-]+": )"\d+\.\d+\.\d+"/gm,
  "nsh.json": /^( {2}"version": "| {2}"build": )[\d.]+/gm,
};

/** A file's text, a manifest's without our own version. */
export const withoutOwnVersion = (rel: string, text: string) => {
  const own = OWN_VERSION[rel.slice(rel.lastIndexOf("/") + 1)];
  return own ? text.replace(own, "$1") : text;
};

/**
 * What a file counts for in a key. nsh rewrites the generated `dir` of locked packages in nsh.lock; the other fields carry the
 * pin. A release changes our own version in the manifests and nothing a test sees, so it stays out: a test that reads nsh.json
 * imports it, which puts the whole file in that test's own closure.
 */
export function inputDigest(rel: string, bytes: Uint8Array) {
  const name = rel.slice(rel.lastIndexOf("/") + 1);
  const text = () => new TextDecoder().decode(bytes);
  if (OWN_VERSION[name]) return sha256(withoutOwnVersion(rel, text()));
  if (name === "nsh.lock") {
    try {
      const data = JSON.parse(text());
      if (Array.isArray(data.packages)) for (const pkg of data.packages) delete pkg?.dir;
      return sha256(JSON.stringify(data));
    } catch {}
  }
  return sha256(bytes);
}

function testCacheDir(env: NodeJS.ProcessEnv = process.env) {
  return env.HOORSE_TEST_CACHE_DIR
    ? resolve(env.HOORSE_TEST_CACHE_DIR)
    : join(cacheRoot(env), "test-results");
}

export interface ClosureResult {
  inputs: string[];
}

/** Fails closed on non-literal dynamic imports, glob imports and non-literal import.meta.url file reads. */
const DYNAMIC_LOOK =
  /(?:^|[^.\w$])(?:import|require)\s*\(|\bimport\s*\.\s*meta\s*\.\s*glob\b|\bnew URL\s*\(/;
const METHOD_LINE = /^[ \t]*(?:import|require)\s*\([^)]*\)\s*\{/gm;
const scanCache = new Map<string, { key: string; result: { safe: boolean; extra: string[] } }>();

function loaderFor(rel: string): "tsx" | "jsx" | "js" | "ts" {
  if (rel.endsWith(".tsx")) return "tsx";
  if (rel.endsWith(".jsx")) return "jsx";
  if (/\.[cm]?js$/.test(rel)) return "js";
  return "ts";
}

function urlInputs(abs: string, code: string) {
  const extra: string[] = [];
  for (const match of code.matchAll(URL_CALL)) {
    const body = match[1];
    if (!body.includes("import.meta.url")) continue;
    const literal = /^\s*(["'])([^"']+)\1\s*,/.exec(body);
    if (!literal) return { safe: false, extra: [] };
    extra.push(resolve(dirname(abs), literal[2]));
  }
  return { safe: true, extra };
}

/** Uses Bun's transpiler so comments and class methods are not mistaken for dynamic calls; any doubt fails closed. */
function scanFile(repoRoot: string, rel: string): { safe: boolean; extra: string[] } {
  const abs = join(repoRoot, rel);
  let stat: fs.Stats;
  let text: string;
  try {
    stat = fs.statSync(abs);
    text = fs.readFileSync(abs, "utf8");
  } catch {
    return { safe: false, extra: [] };
  }
  const key = `${stat.mtimeMs}:${stat.size}`;
  const cached = scanCache.get(abs);
  if (cached?.key === key) return cached.result;
  let result: { safe: boolean; extra: string[] } = { safe: true, extra: [] };
  if (DYNAMIC_LOOK.test(text)) {
    let code = "";
    try {
      code = new Bun.Transpiler({ loader: loaderFor(rel) }).transformSync(text);
    } catch {
      result = { safe: false, extra: [] };
    }
    if (result.safe) {
      const clean = code.replace(METHOD_LINE, "");
      if (
        UNSAFE_GLOB.test(clean) ||
        NON_LITERAL_IMPORT.test(clean) ||
        NON_LITERAL_REQUIRE.test(clean)
      )
        result.safe = false;
      else {
        const urls = urlInputs(abs, clean);
        if (!urls.safe) result.safe = false;
        else result.extra = urls.extra;
      }
    }
  }
  scanCache.set(abs, { key, result });
  return result;
}

function safeDynamicInputs(repoRoot: string, inputs: Set<string>) {
  for (const rel of inputs) {
    if (!/\.[cm]?[jt]sx?$/.test(rel)) continue;
    const { safe, extra } = scanFile(repoRoot, rel);
    if (!safe) return false;
    for (const target of extra) {
      const targetRel = inside(repoRoot, target);
      if (!exists(target) || !targetRel) return false;
      inputs.add(targetRel);
    }
  }
  return true;
}

/** Bun's own resolver/parser: every input of the bundle(s) of these entry files, repo-relative. Null = fail closed. */
export async function closureOf(
  repoRoot: string,
  entryFiles: readonly string[],
  appDir = join(repoRoot, "packages/app"),
): Promise<ClosureResult | null> {
  const entries = entryFiles.map((file) => resolve(file)).filter(exists);
  if (!entries.length) return { inputs: [] };
  const cwd = process.cwd();
  const tsconfig = exists(join(appDir, "tsconfig.json"))
    ? join(appDir, "tsconfig.json")
    : undefined;
  const config: Parameters<typeof Bun.build>[0] & { write: boolean } = {
    entrypoints: entries,
    root: appDir,
    target: "bun",
    metafile: true,
    write: false,
    throw: false,
    external: EXTERNAL,
    ...(tsconfig ? { tsconfig } : {}),
    conditions: ["source", "import"],
    plugins: [
      {
        name: "url-assets", // nsh's `./file?url`: the file itself is the input
        setup(build) {
          build.onResolve({ filter: /^\.{1,2}\/.*\?url$/ }, (args) => ({
            path: resolve(dirname(args.importer), args.path.slice(0, -"?url".length)),
          }));
        },
      },
    ],
  };
  const res = await Bun.build(config);
  if (!res.success || res.logs.length) return null;
  const meta = typeof res.metafile === "string" ? JSON.parse(res.metafile) : res.metafile;
  const inputs = new Set<string>();
  for (const input of Object.keys(meta?.inputs ?? {})) {
    const rel = inside(repoRoot, resolve(cwd, input));
    if (!rel) return null;
    inputs.add(rel);
  }
  if (!safeDynamicInputs(repoRoot, inputs)) return null;
  return { inputs: [...inputs].sort() };
}

type HashFile = (rel: string) => string | null;
export async function closureHashOf(
  repoRoot: string,
  closure: ClosureResult,
  hashOf?: HashFile,
): Promise<string | null> {
  const parts: string[] = [];
  for (const rel of closure.inputs) {
    const digest = hashOf
      ? hashOf(rel)
      : (() => {
          try {
            return sha256(fs.readFileSync(join(repoRoot, rel)));
          } catch {
            return null;
          }
        })();
    if (digest === null) return null;
    parts.push(rel + "\0" + digest);
  }
  return sha256(parts.join("\n"));
}

export interface GlobalsOptions {
  nshVersion: string;
  nshSha?: string;
  bunVersion?: string;
  nodeVersion?: string;
  platform?: string;
  arch?: string;
  appDir?: string;
  omitGenerated?: boolean;
}

async function globalsHash(repoRoot: string, o: GlobalsOptions): Promise<string> {
  const parts: string[] = [];
  const addFile = (rel: string) => {
    const abs = join(repoRoot, rel);
    if (!exists(abs)) return;
    parts.push(rel + "\0" + inputDigest(rel, fs.readFileSync(abs)));
  };
  const addTree = (
    rel: string,
    skip: ReadonlySet<string> = new Set(["node_modules", "target", ".git", ".nsh"]),
  ) => {
    const root = join(repoRoot, rel);
    if (!fs.existsSync(root)) return;
    const walk = (dir: string) => {
      for (const entry of fs
        .readdirSync(dir, { withFileTypes: true })
        .sort((a, b) => a.name.localeCompare(b.name))) {
        if (entry.isDirectory()) {
          if (!skip.has(entry.name)) walk(join(dir, entry.name));
        } else if (entry.isFile()) {
          const abs = join(dir, entry.name);
          const relPath = posix(relative(repoRoot, abs));
          parts.push(relPath + "\0" + inputDigest(relPath, fs.readFileSync(abs)));
        }
      }
    };
    walk(root);
  };
  for (const rel of [
    "package.json",
    "bun.lock",
    "packages/app/package.json",
    "packages/app/bun.lock",
    "packages/app/tsconfig.json",
    "packages/app/theme.json",
    "packages/app/nsh.json",
    "packages/app/nsh.lock",
    "packages/app/scripts/precompile-protocol.mjs",
    "packages/protocol/package.json",
    "packages/protocol/arktype.config.js",
  ])
    addFile(rel);
  // nsh check generates this one, so the nsh check stage key leaves it out.
  if (!o.omitGenerated) addFile("packages/app/.nsh/tsconfig.json");
  addTree("packages/app/native");
  addTree("packages/app/ext");
  addTree("packages/app/src/testing");
  addTree("packages/app/src/app/testing");
  addTree("packages/app/src/core/fixtures");
  const aot = join(repoRoot, "packages/protocol/aot/nsh");
  try {
    const stat = fs.lstatSync(aot);
    if (stat.isSymbolicLink())
      parts.push("packages/protocol/aot/nsh\0link:" + fs.readlinkSync(aot));
    else if (stat.isDirectory()) addTree("packages/protocol/aot/nsh", new Set());
    else addFile("packages/protocol/aot/nsh");
  } catch {
    parts.push("packages/protocol/aot/nsh\0missing");
  }
  for (const [name, value] of [
    ["version", CACHE_VERSION],
    ["nshVersion", o.nshVersion],
    ["nshSha", o.nshSha ?? ""],
    ["bun", o.bunVersion ?? Bun.version],
    ["node", o.nodeVersion ?? DEFAULT_NODE],
    ["platform", o.platform ?? process.platform],
    ["arch", o.arch ?? process.arch],
  ] as const)
    parts.push(name + "\0" + value);
  return sha256(parts.join("\n"));
}

export interface StageEntry {
  version: string;
  key: string;
  stage: string;
  sha: string;
  at: string;
  ms: number;
}

const stageSlug = (stage: string) => stage.replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-|-$/g, "");

/** Local (never synced with test results) cache of build/check stage results. */
export const stageCacheDir = (env: NodeJS.ProcessEnv = process.env) =>
  join(cacheRoot(env), "stage-results");

const stagePath = (stage: string, key: string, env: NodeJS.ProcessEnv) =>
  join(stageCacheDir(env), stageSlug(stage), key + ".json");

/** A stage key like a test key: globals + every file of the app and protocol trees + the exact NSH build. */
export async function stageKey(
  stage: string,
  repoRoot: string,
  o: { nshVersion: string; env?: NodeJS.ProcessEnv },
) {
  const env = o.env ?? process.env;
  const appDir = join(repoRoot, "packages/app");
  const nshBin = Bun.which("nsh", { PATH: env.PATH ?? process.env.PATH }) ?? "";
  let nshSha = "";
  if (nshBin) {
    try {
      nshSha = sha256(fs.readFileSync(fs.realpathSync(nshBin)));
    } catch {}
  }
  const parts = [
    CACHE_VERSION,
    "stage",
    stage,
    await globalsHash(repoRoot, {
      appDir,
      nshVersion: o.nshVersion,
      nshSha,
      platform: process.platform,
      arch: process.arch,
      omitGenerated: true,
    }),
  ];
  const addTree = (rel: string, skip: ReadonlySet<string>) => {
    const root = join(repoRoot, rel);
    if (!fs.existsSync(root)) return;
    const walk = (dir: string) => {
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (entry.isDirectory()) {
          if (!skip.has(entry.name)) walk(join(dir, entry.name));
        } else if (entry.isFile()) {
          const abs = join(dir, entry.name);
          const relPath = posix(relative(repoRoot, abs));
          parts.push(relPath + "\0" + inputDigest(relPath, fs.readFileSync(abs)));
        }
      }
    };
    walk(root);
  };
  addTree("packages/app", new Set(["node_modules", ".nsh", "target", "artifacts", ".git"]));
  addTree("packages/protocol", new Set(["node_modules", "dist", "aot", ".git"]));
  return sha256(parts.join("\n"));
}

export function readStage(stage: string, key: string, env: NodeJS.ProcessEnv = process.env) {
  const entry: StageEntry | undefined = readJson(stagePath(stage, key, env));
  return entry?.version === CACHE_VERSION && entry.key === key && entry.stage === stage && entry.sha
    ? entry
    : undefined;
}

export function recordStage(
  stage: string,
  entry: { key: string; sha: string; ms: number },
  env: NodeJS.ProcessEnv = process.env,
) {
  const full: StageEntry = {
    version: CACHE_VERSION,
    key: entry.key,
    stage,
    sha: entry.sha,
    at: new Date().toISOString(),
    ms: entry.ms,
  };
  writeJson(stagePath(stage, entry.key, env), full);
  return full;
}

export function deleteStage(stage: string, key: string, env: NodeJS.ProcessEnv = process.env) {
  fs.rmSync(stagePath(stage, key, env), { force: true });
}

export interface ResultKeyOptions {
  target: string;
  nshVersion: string;
  nshSha?: string;
  bunVersion?: string;
  nodeVersion?: string;
  platform?: string;
  arch?: string;
  globalsHash: string;
  testClosureHash: string;
  sourcesHash?: string;
}

export function resultKey(o: ResultKeyOptions) {
  return sha256(
    [
      CACHE_VERSION,
      "target",
      o.target,
      "nsh",
      o.nshVersion,
      o.nshSha ?? "",
      "bun",
      o.bunVersion ?? Bun.version,
      "node",
      o.nodeVersion ?? DEFAULT_NODE,
      "host",
      (o.platform ?? process.platform) + "-" + (o.arch ?? process.arch),
      "globals",
      o.globalsHash,
      "test",
      o.testClosureHash,
      "sources",
      o.sourcesHash ?? "",
    ].join("\0"),
  );
}

export interface CacheEntry {
  version: string;
  key: string;
  file: string;
  target: string;
  sha: string;
  at: string;
  ms: number;
  tests: number;
  log: string;
}

export interface Observation {
  version: string;
  file: string;
  target: string;
  testClosureHash: string;
  nshVersion: string;
  entries: string[];
  sources: string[];
  unresolved: string[];
  /** Fast-path cache: test closure inputs, hashed; entry source inputs, hashed. */
  testInputs?: string[];
  sourcePaths?: string[];
  sourcesHash?: string;
  at: string;
}

export interface FileState {
  file: string;
  testClosureHash?: string;
  testInputs?: string[];
  obs?: Observation;
  key?: string;
}

export type Lookup =
  | { kind: "cached"; entry: CacheEntry; state: FileState }
  | { kind: "run"; state: FileState }
  | { kind: "uncacheable"; reason: string; state: FileState };

export interface AppCache {
  repoRoot: string;
  appDir: string;
  dir: string;
  target: string;
  sha: string;
  host: string;
  enabled: boolean;
  noCache: boolean;
  nshVersion: string;
  nshSha: string;
  globals: string;
  env: NodeJS.ProcessEnv;
  flakesLog: string;
  lookup(file: string): Promise<Lookup>;
  green(
    file: string,
    state: FileState,
    o: {
      pid: number;
      stdout: string;
      stderr: string;
      ms: number;
      maps?: { sources: string[]; unresolved: string[] } | null;
    },
  ): Promise<CacheEntry | undefined>;
  red(file: string, state: FileState, o: { stdout: string; stderr: string }): void;
  sync(direction: "pull" | "push"): void;
}

const writeJson = (path: string, value: unknown) => {
  fs.mkdirSync(dirname(path), { recursive: true });
  const tmp = path + ".tmp." + process.pid + "." + Math.random().toString(16).slice(2);
  fs.writeFileSync(tmp, JSON.stringify(value));
  fs.renameSync(tmp, path);
};
/** A cache file's JSON, or undefined when it is missing or not JSON; callers check the version and keys. */
const readJson = (path: string) => {
  try {
    return JSON.parse(fs.readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
};

const observationId = (file: string, testClosureHash: string, target: string) =>
  sha256(file + "\0" + testClosureHash + "\0" + target);
const observationPath = (dir: string, target: string, file: string, testClosureHash: string) =>
  join(dir, "obs", target, observationId(file, testClosureHash, target) + ".json");
const resultPath = (dir: string, target: string, key: string) =>
  join(dir, "results", target, key + ".json");
const obsIndexPath = (dir: string, target: string, file: string) =>
  join(dir, "obs", target, "index", sha256(file) + ".json");
export function writeObservation(dir: string, target: string, file: string, obs: Observation) {
  writeJson(observationPath(dir, target, file, obs.testClosureHash), obs);
  if (obs.testInputs)
    writeJson(obsIndexPath(dir, target, file), {
      version: CACHE_VERSION,
      file,
      target,
      nshVersion: obs.nshVersion,
      testClosureHash: obs.testClosureHash,
      testInputs: obs.testInputs,
      at: obs.at,
    });
}
const readObservation = (
  dir: string,
  target: string,
  file: string,
  testClosureHash: string,
): Observation | undefined => {
  const obs: Observation | undefined = readJson(
    observationPath(dir, target, file, testClosureHash),
  );
  return obs?.version === CACHE_VERSION ? obs : undefined;
};
const readResult = (dir: string, target: string, key: string): CacheEntry | undefined =>
  readJson(resultPath(dir, target, key));
const deleteResult = (dir: string, target: string, key: string) =>
  fs.rmSync(resultPath(dir, target, key), { force: true });

const appRelative = (appDir: string, file: string) =>
  file.startsWith("packages/app/")
    ? file.slice("packages/app/".length)
    : posix(relative(appDir, resolve(appDir, file)));

export function parseNshSources(raw: readonly string[], appDir: string, repoRoot: string) {
  const sources = new Set<string>();
  const unresolved = new Set<string>();
  for (const source of raw) {
    if (source === "nsh" || source.startsWith("nsh/") || source.startsWith("nsh:")) continue;
    if (source.includes("/.nsh/test/") || source.startsWith(".nsh/test/")) continue;
    const clean = source.startsWith("file://")
      ? decodeURIComponent(new URL(source).pathname)
      : source;
    const candidates = [resolve(appDir, clean), resolve(repoRoot, clean)];
    if (clean.startsWith("/")) candidates.unshift(clean);
    const found = candidates.find(exists);
    const rel = found ? inside(repoRoot, found) : null;
    if (rel) sources.add(rel);
    else unresolved.add(source);
  }
  return { sources: [...sources].sort(), unresolved: [...unresolved].sort() };
}

/** An entry's map sources; null for the test's own bundle (`x.test.ts.run.js`), which its closure covers. */
const mapSources = (path: string) => {
  const map: { file?: unknown; sources?: unknown } | undefined = readJson(path);
  if (typeof map?.file === "string" && map.file.endsWith(".run.js")) return null;
  return Array.isArray(map?.sources)
    ? map.sources.filter((source): source is string => typeof source === "string")
    : [];
};

export function readBundleMaps(appDir: string, repoRoot: string, pid: number) {
  const build = join(appDir, ".nsh/test/build");
  let dirs: string[];
  try {
    dirs = fs.readdirSync(build).filter((name) => name.startsWith(pid + "-"));
  } catch {
    return null;
  }
  if (!dirs.length) return null;
  const raw: string[] = [];
  let files = 0;
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile() && entry.name.endsWith(".js.map")) {
        const sources = mapSources(path);
        if (!sources) continue;
        raw.push(...sources);
        files++;
      }
    }
  };
  for (const dir of dirs) walk(join(build, dir));
  if (!files) return null;
  return { ...parseNshSources(raw, appDir, repoRoot), files };
}

/** Watches .nsh/test/build/<pid>-* while nsh test runs: NSH deletes its bundle dirs when the run exits. */
export function watchBundleMaps(appDir: string, repoRoot: string, pid: number, intervalMs = 100) {
  const build = join(appDir, ".nsh/test/build");
  const raw = new Set<string>();
  const seen = new Set<string>();
  let files = 0;
  const scan = () => {
    let dirs: string[];
    try {
      dirs = fs.readdirSync(build);
    } catch {
      return;
    }
    for (const name of dirs) {
      if (!name.startsWith(pid + "-")) continue;
      const walk = (dir: string) => {
        let entries: fs.Dirent[];
        try {
          entries = fs.readdirSync(dir, { withFileTypes: true });
        } catch {
          return;
        }
        for (const entry of entries) {
          const path = join(dir, entry.name);
          if (entry.isDirectory()) walk(path);
          else if (entry.isFile() && entry.name.endsWith(".js.map") && !seen.has(path)) {
            seen.add(path);
            const sources = mapSources(path);
            if (!sources) continue;
            for (const source of sources) raw.add(source);
            files++;
          }
        }
      };
      walk(join(build, name));
    }
  };
  scan();
  const timer = setInterval(scan, intervalMs);
  timer.unref?.();
  return {
    stop() {
      clearInterval(timer);
      scan();
      if (!files) return null;
      return { ...parseNshSources([...raw], appDir, repoRoot), files };
    },
  };
}

export function bundledEntries(stdout: string, appDir: string, repoRoot: string) {
  const out = new Set<string>();
  for (const match of Bun.stripANSI(stdout).matchAll(/^✓ bundled (\S+) \(/gim)) {
    const raw = match[1];
    const abs = [resolve(appDir, raw), resolve(repoRoot, raw), raw].find(
      (path) => exists(path) && (path.startsWith("/") || exists(resolve(appDir, path))),
    );
    const found = abs ? inside(repoRoot, abs) : null;
    if (found) out.add(found);
  }
  return [...out].sort();
}

export function greenSummary(stdout: string): { tests: number } | null {
  const clean = Bun.stripANSI(stdout);
  let last: { tests: number; passed: number; failed: number } | undefined;
  for (const match of clean.matchAll(/^✓ (\d+) tests?: (\d+) passed, (\d+) failed \(/gm))
    last = { tests: Number(match[1]), passed: Number(match[2]), failed: Number(match[3]) };
  return last && last.tests >= 1 && last.passed === last.tests && last.failed === 0
    ? { tests: last.tests }
    : null;
}

interface SourcesHelpers {
  hashFile?: HashFile;
  entryClosure?: (entry: string) => Promise<ClosureResult | null>;
}

/** The sorted files a test's opened entries bundle: their closures plus the NSH-observed sources. */
async function sourceInputsOf(
  repoRoot: string,
  appDir: string,
  obs: Pick<Observation, "entries" | "sources">,
  helpers: SourcesHelpers = {},
): Promise<string[] | null> {
  const inputs = new Set<string>(obs.sources);
  for (const entry of obs.entries) {
    const closure = helpers.entryClosure
      ? await helpers.entryClosure(entry)
      : await closureOf(repoRoot, [join(repoRoot, entry)], appDir);
    if (!closure) return null;
    for (const input of closure.inputs) inputs.add(input);
  }
  const paths = [...inputs].sort();
  const hashOf =
    helpers.hashFile ??
    ((rel: string) => {
      try {
        return sha256(fs.readFileSync(join(repoRoot, rel)));
      } catch {
        return null;
      }
    });
  for (const rel of paths) if (hashOf(rel) === null) return null;
  return paths;
}

function hashSourceList(
  paths: readonly string[],
  unresolved: readonly string[],
  hashFile?: HashFile,
) {
  const parts: string[] = [];
  for (const rel of [...new Set(paths)].sort()) {
    const digest = hashFile ? hashFile(rel) : null;
    if (digest === null || digest === undefined) return null;
    parts.push(rel + "\0" + digest);
  }
  for (const raw of [...unresolved].sort()) parts.push("?" + raw);
  return sha256(parts.join("\n"));
}

/** Hashes test closure inputs when their hashes match the stored test closure hash. */
function hashTestInputs(inputs: readonly string[], hashFile: HashFile) {
  const parts: string[] = [];
  for (const rel of [...inputs].sort()) {
    const digest = hashFile(rel);
    if (digest === null) return null;
    parts.push(rel + "\0" + digest);
  }
  return sha256(parts.join("\n"));
}

const firstFailure = (stdout: string, stderr: string) => {
  const lines = Bun.stripANSI(stderr + "\n" + stdout)
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const failure = lines.find((line) => /^(✗|error[:\s]|FAILED)/.test(line)) ?? lines[0] ?? "";
  return failure.slice(0, 300);
};

function sharedSync(dir: string, direction: "pull" | "push", env: NodeJS.ProcessEnv) {
  const setting = env.HOORSE_TEST_RESULTS_SHARED;
  if (setting === "off") return;
  try {
    // The devcache mount (HOORSE_DEVCACHE) when this host has it, else the remote in HOORSE_TEST_RESULTS_REMOTE.
    const devcache = env.HOORSE_DEVCACHE;
    const local =
      devcache && fs.existsSync(devcache) ? join(devcache, "hoorse-test-results") : null;
    const remote =
      setting && setting !== "on"
        ? setting.replace(/\/$/, "")
        : (local ?? env.HOORSE_TEST_RESULTS_REMOTE ?? null);
    if (!remote) return;
    const args = ["-a", "--ignore-existing", "--timeout=15"];
    if (remote.includes(":"))
      args.push(
        "-e",
        "ssh -o BatchMode=yes -o ConnectTimeout=3",
        `--rsync-path=mkdir -p ${remote.slice(remote.indexOf(":") + 1)} && rsync`,
      );
    fs.mkdirSync(dir, { recursive: true });
    if (!remote.includes(":")) fs.mkdirSync(remote, { recursive: true });
    if (direction === "pull") args.push(remote + "/", dir + "/");
    else args.push(dir + "/", remote + "/");
    const res = Bun.spawnSync(["rsync", ...args], {
      stdout: "ignore",
      stderr: "ignore",
      timeout: 20_000,
    });
    void res;
  } catch {}
}

export async function prepareAppCache(o: {
  repoRoot: string;
  appDir: string;
  target: string;
  sha?: string;
  host?: string;
  env?: NodeJS.ProcessEnv;
  noCache?: boolean;
  nshVersion?: string;
  nshSha?: string;
  nshBin?: string;
}): Promise<AppCache> {
  const env = o.env ?? process.env;
  const dir = testCacheDir(env);
  const sha = o.sha ?? env.HOORSE_CI_SHA ?? "unknown";
  const host = o.host ?? hostname().split(".")[0] ?? "unknown";
  let nshVersion = o.nshVersion;
  let nshSha = "";
  const nshBin = o.nshBin ?? Bun.which("nsh") ?? "";
  if (!nshVersion) {
    if (nshBin) {
      try {
        const res = Bun.spawnSync([nshBin, "--version"], { stdout: "pipe", stderr: "ignore" });
        nshVersion = res.exitCode === 0 ? res.stdout.toString().trim() : "nsh unknown";
      } catch {
        nshVersion = "nsh unknown";
      }
    } else nshVersion = "nsh unknown";
  }
  if (o.nshSha !== undefined) nshSha = o.nshSha;
  else if (nshBin) {
    try {
      nshSha = sha256(fs.readFileSync(fs.realpathSync(nshBin)));
    } catch {}
  }
  const globals = await globalsHash(o.repoRoot, { appDir: o.appDir, nshVersion, nshSha });
  const hashCache = new Map<string, { mtimeMs: number; size: number; digest: string }>();
  const hashFile: HashFile = (rel) => {
    const abs = join(o.repoRoot, rel);
    try {
      const stat = fs.statSync(abs);
      const cached = hashCache.get(rel);
      if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size)
        return cached.digest;
      const digest = sha256(fs.readFileSync(abs));
      hashCache.set(rel, { mtimeMs: stat.mtimeMs, size: stat.size, digest });
      return digest;
    } catch {
      hashCache.delete(rel);
      return null;
    }
  };
  const noCache = !!o.noCache;
  const enabled = !noCache;
  const testClosureFor = async (name: string) => {
    const index:
      | {
          version?: string;
          file?: string;
          target?: string;
          nshVersion?: string;
          testClosureHash?: string;
          testInputs?: string[];
        }
      | undefined = readJson(obsIndexPath(dir, o.target, name));
    if (
      index &&
      index.version === CACHE_VERSION &&
      index.file === name &&
      index.target === o.target &&
      index.nshVersion === nshVersion &&
      typeof index.testClosureHash === "string" &&
      Array.isArray(index.testInputs) &&
      hashTestInputs(index.testInputs, hashFile) === index.testClosureHash
    )
      return { hash: index.testClosureHash, inputs: index.testInputs };
    const closure = await closureOf(o.repoRoot, [resolve(o.appDir, name)], o.appDir);
    if (!closure) return null;
    const hash = await closureHashOf(o.repoRoot, closure, hashFile);
    return hash ? { hash, inputs: closure.inputs } : null;
  };
  const refreshedObservation = async (obs: Observation, testInputs: string[] | undefined) => {
    if (obs.sourcePaths && obs.sourcesHash) {
      const unchanged = hashSourceList(obs.sourcePaths, obs.unresolved, hashFile);
      if (unchanged === obs.sourcesHash) return { obs, sourcesHash: unchanged };
      const paths = await sourceInputsOf(o.repoRoot, o.appDir, obs, { hashFile });
      if (!paths) return undefined;
      const fresh = hashSourceList(paths, obs.unresolved, hashFile);
      if (!fresh) return undefined;
      const updated = { ...obs, sourcePaths: paths, sourcesHash: fresh };
      writeObservation(dir, o.target, obs.file, updated);
      return { obs: updated, sourcesHash: fresh };
    }
    const paths = await sourceInputsOf(o.repoRoot, o.appDir, obs, { hashFile });
    if (!paths) return undefined;
    const sourcesHash = hashSourceList(paths, obs.unresolved, hashFile);
    if (!sourcesHash) return undefined;
    const updated = {
      ...obs,
      sourcePaths: paths,
      sourcesHash,
      testInputs: obs.testInputs ?? testInputs,
    };
    writeObservation(dir, o.target, obs.file, updated);
    return { obs: updated, sourcesHash };
  };
  const observationFor = async (
    name: string,
    testClosureHash: string,
    testInputs: string[] | undefined,
  ) => {
    const obs = readObservation(dir, o.target, name, testClosureHash);
    if (
      !obs ||
      obs.testClosureHash !== testClosureHash ||
      obs.nshVersion !== nshVersion ||
      obs.file !== name ||
      obs.target !== o.target
    )
      return undefined;
    return refreshedObservation(obs, testInputs);
  };
  const cache: AppCache = {
    repoRoot: o.repoRoot,
    appDir: o.appDir,
    dir,
    target: o.target,
    sha,
    host,
    enabled,
    noCache,
    nshVersion,
    nshSha,
    globals,
    env,
    flakesLog: join(dir, "flakes.log"),
    async lookup(file: string): Promise<Lookup> {
      const name = appRelative(o.appDir, file);
      const closure = await testClosureFor(name);
      if (!closure)
        return {
          kind: "uncacheable",
          reason: "bundle failed or unsafe dynamic construct",
          state: { file: name },
        };
      const found = await observationFor(name, closure.hash, closure.inputs);
      if (found) {
        const key = resultKey({
          target: o.target,
          nshVersion,
          nshSha,
          globalsHash: globals,
          testClosureHash: closure.hash,
          sourcesHash: found.sourcesHash,
        });
        const state: FileState = {
          file: name,
          testClosureHash: closure.hash,
          testInputs: closure.inputs,
          obs: found.obs,
          key,
        };
        if (!noCache) {
          const entry = readResult(dir, o.target, key);
          if (
            entry &&
            entry.version === CACHE_VERSION &&
            entry.key === key &&
            entry.file === name &&
            entry.target === o.target &&
            entry.sha
          )
            return { kind: "cached", entry, state };
        }
        return { kind: "run", state };
      }
      return {
        kind: "run",
        state: { file: name, testClosureHash: closure.hash, testInputs: closure.inputs },
      };
    },
    async green(file, state, { pid, stdout, stderr, ms, maps: givenMaps }) {
      const name = appRelative(o.appDir, file);
      if (!state.testClosureHash) return undefined;
      // NSH prints its build lines, bundled entries and test summary to stderr; combine both streams.
      const output = stdout + "\n" + stderr;
      const summary = greenSummary(output);
      if (!summary) return undefined;
      let obs = state.obs;
      if (
        obs &&
        (obs.testClosureHash !== state.testClosureHash ||
          obs.nshVersion !== nshVersion ||
          obs.file !== name ||
          obs.target !== o.target)
      )
        obs = undefined;
      if (!obs) {
        const entries = bundledEntries(output, o.appDir, o.repoRoot);
        const maps =
          givenMaps !== undefined ? givenMaps : readBundleMaps(o.appDir, o.repoRoot, pid);
        // One without the other: this NSH reports it in a way the parsers don't know, so nothing is stored.
        if (!entries.length !== !maps) return undefined;
        obs = {
          version: CACHE_VERSION,
          file: name,
          target: o.target,
          testClosureHash: state.testClosureHash,
          nshVersion,
          entries,
          sources: maps?.sources ?? [],
          unresolved: maps?.unresolved ?? [],
          at: new Date().toISOString(),
        };
      }
      const paths = await sourceInputsOf(o.repoRoot, o.appDir, obs, { hashFile });
      if (!paths) return undefined;
      const sourcesHash = hashSourceList(paths, obs.unresolved, hashFile);
      if (!sourcesHash) return undefined;
      obs = {
        ...obs,
        testInputs: state.testInputs ?? obs.testInputs,
        sourcePaths: paths,
        sourcesHash,
      };
      writeObservation(dir, o.target, name, obs);
      const key = resultKey({
        target: o.target,
        nshVersion,
        nshSha,
        globalsHash: globals,
        testClosureHash: state.testClosureHash,
        sourcesHash,
      });
      const entry: CacheEntry = {
        version: CACHE_VERSION,
        key,
        file: name,
        target: o.target,
        sha,
        at: new Date().toISOString(),
        ms,
        tests: summary.tests,
        log: "logs/" + key + ".log",
      };
      fs.mkdirSync(join(dir, "logs"), { recursive: true });
      fs.writeFileSync(join(dir, "logs", key + ".log"), output.slice(0, 64 * 1024));
      writeJson(resultPath(dir, o.target, key), entry);
      return entry;
    },
    red(file, state, { stdout, stderr }) {
      const name = appRelative(o.appDir, file);
      if (!state.key) return;
      if (!readResult(dir, o.target, state.key)) return;
      deleteResult(dir, o.target, state.key);
      fs.mkdirSync(dir, { recursive: true });
      const line =
        "time=" +
        new Date().toISOString() +
        " file=" +
        name +
        " key=" +
        state.key +
        " sha=" +
        sha +
        " host=" +
        host +
        " failure=" +
        firstFailure(stdout, stderr).replaceAll("\n", " | ") +
        "\n";
      fs.appendFileSync(join(dir, "flakes.log"), line);
    },
    sync(direction) {
      if (!noCache) sharedSync(dir, direction, env);
    },
  };
  return cache;
}
