import { balanceFiles } from "../test-utils/test-shards";

export interface GateJob {
  name: string;
  minutes: number;
  tier: "fast" | "full";
  files: string[];
}

export const isTest = (path: string) => /^(src|scripts|test-utils)\/.*\.test\.ts$/.test(path);

const needsService = new Set([
  "src/accounts/claude/automation-native.test.ts",
  "src/accounts/claude/exhaustion.test.ts",
  "src/accounts/claude/models.test.ts",
  "src/accounts/claude/opencode.test.ts",
  "src/accounts/claude/websearch.test.ts",
  "src/delegation-catalog/catalog-policy.test.ts",
  "src/delegation-catalog/catalog.test.ts",
  "src/delegation-catalog/clients.test.ts",
  "src/delegation-catalog/code-mode.test.ts",
  "src/delegation-catalog/loading.test.ts",
  "src/delegation/cleanup.test.ts",
  "src/mcp/folder.test.ts",
  "src/mcp/folder-identity.test.ts",
  "src/skills/bundled.test.ts",
  "test-utils/opencode.test.ts",
]);

const isFull = (path: string) =>
  path.endsWith(".e2e.test.ts") || path.includes("/test/integration/") || needsService.has(path);

export function gateJobs(paths: readonly string[], timings: Record<string, number>): GateJob[] {
  const tests = paths.filter(isTest).sort();
  const full = tests.filter(isFull);
  return [
    { name: "checks", minutes: 8, tier: "fast", files: [] },
    { name: "plugin-units", minutes: 8, tier: "fast", files: tests.filter((p) => !isFull(p)) },
    ...(full.length ? balanceFiles(full, timings, Math.min(full.length, 6)) : []).map(
      (files, index): GateJob => ({ name: `e2e-${index + 1}`, minutes: 20, tier: "full", files }),
    ),
  ];
}

/** Runtime skills are Markdown but loaded from disk as part of the plugin and tested. */
export const isDocsOnly = (path: string) =>
  !path.startsWith("src/skills/assets/") &&
  (/\.(md|mdx)$/i.test(path) ||
    /^(docs|research|\.dev)\//.test(path) ||
    path.includes("/research/") ||
    path === "LICENSE");

const definitions = new Set([
  "scripts/ci-local.ts",
  "scripts/ci-local-guard.ts",
  "scripts/ci-registry.ts",
  "scripts/ci-jobs.ts",
  "scripts/ci-runtime.ts",
  "scripts/ci-owned-temp.ts",
  "test-utils/test-shards.ts",
]);
const shardInventoryTest = "test-utils/test-shards.test.ts";

export interface TreeEntry {
  path: string;
  object: string;
}

/** Git -z emits raw paths, including tabs or newlines, and ends with NUL. */
export function treeEntries(output: string): TreeEntry[] {
  return output
    .split("\0")
    .filter(Boolean)
    .map((line) => {
      const tab = line.indexOf("	");
      return { path: line.slice(tab + 1), object: line.slice(0, tab) };
    });
}

function jobReads(job: GateJob, path: string): boolean {
  if (definitions.has(path) || path === "package.json" || path === "bun.lock") return true;
  if (job.name === "checks") return true;
  if (/^tsconfig.*\.json$/.test(path) || path === "bunfig.toml" || path.startsWith("patches/"))
    return true;
  if (job.files.includes(path)) return true;
  if (isTest(path)) return false;
  if (path === "test-utils/ci-timings.json") return job.files.includes(shardInventoryTest);
  return path.startsWith("src/") || path.startsWith("test-utils/");
}

export function inputKeys(
  jobs: readonly GateJob[],
  entries: readonly TreeEntry[],
  runtime: string,
) {
  const source = entries
    .filter(({ path }) => !isDocsOnly(path))
    .sort((a, b) => a.path.localeCompare(b.path, "en", { sensitivity: "variant" }));
  return new Map(
    jobs.map((job) => {
      // The shard inventory test scans filenames, but does not read other jobs' test contents.
      const inventory = job.files.includes(shardInventoryTest)
        ? source
            .map(({ path }) => path)
            .filter(
              (path) =>
                (path.startsWith("src/") || path.startsWith("test-utils/")) &&
                path.endsWith("test.ts"),
            )
        : [];
      const reads = source.filter(({ path }) => jobReads(job, path));
      const key = new Bun.CryptoHasher("sha256")
        .update(JSON.stringify([runtime, job, reads, inventory]))
        .digest("hex");
      return [job.name, key];
    }),
  );
}

export function selectJobs(jobs: readonly GateJob[], full: boolean, only?: readonly string[]) {
  if (!only) return jobs.filter((job) => full || job.tier === "fast");
  for (const name of only)
    if (!jobs.some((job) => job.name === name))
      throw new Error(`no job named ${name} (see --jobs)`);
  return jobs.filter((job) => only.includes(job.name));
}

export function planJobs<T>(
  jobs: readonly GateJob[],
  force: boolean,
  passed: (job: GateJob) => T | undefined,
) {
  const reused = new Map<string, T>();
  const run = jobs.filter((job) => {
    const record = force ? undefined : passed(job);
    if (!record) return true;
    reused.set(job.name, record);
    return false;
  });
  return { run, reused };
}
