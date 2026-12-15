import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gateJobs, inputKeys, planJobs, selectJobs, treeEntries } from "./ci-jobs";
import { jobEnv } from "./ci-runtime";

const paths = [
  "scripts/ci-local.test.ts",
  "src/accounts/model.test.ts",
  "src/runtime/promise.test.ts",
  "src/accounts/claude/cc-proxy.e2e.test.ts",
  "src/mcp/folder.test.ts",
  "src/delegation/local.e2e.test.ts",
];
const jobs = gateJobs(paths, {});
const entry = (path: string, object = "old") => ({ path, object });
const source = [
  entry("package.json"),
  entry("src/runtime/start.ts"),
  entry("scripts/ci-local.ts"),
  ...paths.map((path) => entry(path)),
];
const keys = (entries = source, graph = jobs, runtime = "bun-1.4.4/darwin-arm64") =>
  inputKeys(graph, entries, runtime);

test("fast and release tiers cover each test once", () => {
  expect(selectJobs(jobs, false).map((job) => job.name)).toEqual(["checks", "plugin-units"]);
  expect(
    selectJobs(jobs, false)
      .flatMap((job) => job.files)
      .toSorted(),
  ).toEqual(paths.slice(0, 3).toSorted());
  expect(
    selectJobs(jobs, true)
      .flatMap((job) => job.files)
      .toSorted(),
  ).toEqual(paths.toSorted());
  expect(selectJobs(jobs, false, ["e2e-1"]).map((job) => job.name)).toEqual(["e2e-1"]);
  expect(() => selectJobs(jobs, false, ["missing"])).toThrow("no job named missing");
});

test("same Git tree and docs-only changes reuse every key", () => {
  expect(keys(source.toReversed())).toEqual(keys());
  expect(
    keys([
      ...source,
      entry("README.md"),
      entry("src/accounts/claude/README.md"),
      entry("docs/new.json"),
      entry("research/timing.csv"),
    ]),
  ).toEqual(keys());
});

test("a test invalidates its own job and repository checks, not release tests", () => {
  const changed = keys(
    source.map((item) => (item.path === paths[2] ? entry(item.path, "new") : item)),
  );
  expect(
    jobs.filter(({ name }) => changed.get(name) !== keys().get(name)).map(({ name }) => name),
  ).toEqual(["checks", "plugin-units"]);
});

test("shared gate source or the runtime invalidates every key; a job definition invalidates only that job", () => {
  const changed = keys(
    source.map((item) => (item.path === "scripts/ci-local.ts" ? entry(item.path, "new") : item)),
  );
  for (const { name } of jobs) {
    expect(changed.get(name)).not.toBe(keys().get(name));
    expect(keys(source, jobs, "bun-new").get(name)).not.toBe(keys().get(name));
  }
  const modified = keys(
    source,
    jobs.map((job) => (job.name === "plugin-units" ? { ...job, minutes: 99 } : job)),
  );
  expect(
    jobs.filter(({ name }) => modified.get(name) !== keys().get(name)).map(({ name }) => name),
  ).toEqual(["plugin-units"]);
});

test("runtime skill Markdown is a plugin input, not documentation", () => {
  const modified = keys([...source, entry("src/skills/assets/hoorse/SKILL.md")]);
  expect(modified.get("plugin-units")).not.toBe(keys().get("plugin-units"));
  expect(modified.get("checks")).not.toBe(keys().get("checks"));
});

test("the shard inventory check depends on timings and test paths, not other test contents", () => {
  const inventory = "test-utils/test-shards.test.ts";
  const graph = gateJobs([...paths, inventory], {});
  const files = [...source, entry(inventory)];
  const base = keys(files, graph).get("plugin-units");
  const timing = entry("test-utils/ci-timings.json");
  expect(keys([...files, timing], graph).get("plugin-units")).not.toBe(base);
  const added = entry("src/other/new.e2e.test.ts");
  expect(keys([...files, added], graph).get("plugin-units")).not.toBe(base);
  expect(
    keys(
      files.map((item) => (item.path === paths[5] ? entry(item.path, "changed") : item)),
      graph,
    ).get("plugin-units"),
  ).toBe(base);
});

test("only passes are reused, and force ignores them", () => {
  const reused = (job: { name: string }) => (job.name === "checks" ? "abc" : undefined);
  expect(planJobs(jobs, false, reused).run).toEqual(jobs.slice(1));
  expect(planJobs(jobs, false, reused).reused.get("checks")).toBe("abc");
  expect(planJobs(jobs, true, reused).run).toEqual(jobs);
});

test("tree parser preserves paths containing whitespace", () => {
  expect(treeEntries("100644 blob abc\tsrc/t\tab\n.ts\0")).toEqual([
    entry("src/t\tab\n.ts", "100644 blob abc"),
  ]);
});

test("each CI job has its own Bun install cache", () => {
  const root = mkdtempSync(join(tmpdir(), "oi-ci-install-cache-"));
  try {
    const shared = join(root, "shared");
    const units = join(root, "units");
    const e2e = join(root, "e2e");
    const first = jobEnv(units, process.execPath, shared);
    const second = jobEnv(e2e, process.execPath, shared);
    expect(first.BUN_INSTALL_CACHE_DIR).toBe(join(units, "bun-cache"));
    expect(second.BUN_INSTALL_CACHE_DIR).toBe(join(e2e, "bun-cache"));
    expect(first.HOORSE_TEST_OPENCODE_CACHE).toBe(join(shared, "opencode-cache"));
    expect(second.HOORSE_TEST_OPENCODE_CACHE).toBe(first.HOORSE_TEST_OPENCODE_CACHE);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
