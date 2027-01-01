import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { JOBS, reads } from "./ci-local";
import { GITHUB_JOBS, newestPassed, plan, WORKFLOW } from "./ci-plan";

const root = join(import.meta.dir, "..");
const tracked = new Set(
  Bun.spawnSync(["git", "ls-files"], { cwd: root }).stdout.toString().split("\n").filter(Boolean),
);
// An rb.sh mirror has no .git, so git lists nothing and the cases that plan over the checkout have none to read
// (the gate's tree and a pull request's checkout have one): they skip, saying so, instead of failing on undefined.
const planTest = tracked.size
  ? test
  : (name: string, body: () => void) =>
      test.skip(`${name} (skipped: no git checkout, as in an rb.sh mirror)`, body);
const of = (...changed: string[]) => plan(changed, tracked, root);
const first = (prefix: string) =>
  [...tracked].find((path) => path.startsWith(prefix) && path.endsWith(".ts"))!;

test("every GitHub job names gate jobs that read paths", () => {
  for (const jobs of Object.values(GITHUB_JOBS))
    for (const name of jobs)
      expect(Array.isArray(JOBS.find((job) => job.name === name)?.inputs)).toBe(true);
});

test("a push is compared with the newest commit below it that passed, its own included", () => {
  const history = ["d", "c", "b", "a"];
  expect(newestPassed(history, new Set(["a", "b", "elsewhere"]))).toBe("b");
  expect(newestPassed(history, new Set(["a", "d"]))).toBe("d");
  expect(newestPassed(history, new Set(["elsewhere"]))).toBeUndefined();
});

planTest("nothing changed since the commit that passed: no job runs", () => {
  expect(of()).toEqual({ plugin: false, app: false });
});

planTest("a change nothing in a GitHub job reads leaves both jobs out", () => {
  expect(of("docs/testing.md", "README.md", first("packages/server/src/"))).toEqual({
    plugin: false,
    app: false,
  });
  expect(of(first("packages/cli/"))).toEqual({ plugin: false, app: false });
});

planTest(
  "an app change runs the app, a plugin change the app imports both, any other only the plugin's",
  () => {
    expect(of(first("packages/app/src/"))).toEqual({ plugin: false, app: true });
    expect(of("packages/oc-plugin/src/work/shared.ts")).toEqual({ plugin: true, app: true });
    expect(of("packages/oc-plugin/src/index.ts")).toEqual({ plugin: true, app: false });
    expect(of("packages/oc-plugin/src/work/state.ts")).toEqual({ plugin: true, app: false });
    expect(of(first("packages/protocol/src/"))).toEqual({ plugin: false, app: true });
  },
);

planTest(
  "a file the workflow runs by path runs every job, and one only the local gate runs runs none",
  () => {
    const workflow = [...tracked]
      .filter((path) => path.startsWith(".github/") && path.endsWith(".yml"))
      .map((path) => readFileSync(join(root, path), "utf8").replaceAll(/^\s*#.*$/gm, ""))
      .join("\n");
    // The planner, and the gate its skip notice points to, test nothing there.
    const named = [...tracked].filter(
      (path) =>
        /^(scripts|test-utils)\//.test(path) &&
        !/ci-(plan|local)\.ts$/.test(path) &&
        workflow.includes(path),
    );
    expect(named.length).toBeGreaterThan(0);
    expect(named.filter((path) => !WORKFLOW.test(path))).toEqual([]);
    for (const path of named) expect([path, of(path)]).toEqual([path, { plugin: true, app: true }]);
    expect(of("test-utils/opencode.test.ts", "scripts/app-sweep.ts")).toEqual({
      plugin: false,
      app: false,
    });
  },
);

// The app job reads only the plugin files its sources import by package name (PLUGIN_FOR_APP in ci-local.ts); ci-reach.ts
// follows relative imports, never `hoorse-oc-plugin/<export>`, so this is what notices a new one.
const IMPORT = /["'`]hoorse-oc-plugin(?:\/([^"'`\s]*))?["'`]/g;
function appInputs() {
  const { inputs } = JOBS.find((job) => job.name === "app")!;
  if (typeof inputs === "string") throw new Error("the app job has no path inputs");
  return inputs;
}

planTest("the app job reads every plugin file its sources import by package name", () => {
  const inputs = appInputs();
  const plugin = "packages/oc-plugin/";
  const { exports }: { exports: Record<string, string> } = JSON.parse(
    readFileSync(join(root, plugin, "package.json"), "utf8"),
  );
  // The source a generated `aot/**.js` export is emitted from (scripts/aot.ts).
  const source = (target: string) => target.replace(/^\.\/aot\/(.*)\.js$/, "./$1.ts").slice(2);
  const imported = new Map<string, string>();
  for (const path of tracked) {
    if (!/\.[cm]?[jt]sx?$/.test(path) || !reads(path, inputs)) continue;
    for (const [, name = ""] of readFileSync(join(root, path), "utf8").matchAll(IMPORT)) {
      const wildcard = Object.keys(exports).find(
        (key) => key.endsWith("/*") && `./${name}`.startsWith(key.slice(0, -1)),
      );
      const target =
        exports[name ? `./${name}` : "."] ??
        (wildcard && exports[wildcard].replace("*", name.slice(wildcard.length - 2)));
      imported.set(
        `hoorse-oc-plugin/${name} (${path})`,
        target ? plugin + source(target) : "(no such export)",
      );
    }
  }
  expect(imported.size).toBeGreaterThan(0);
  for (const [specifier, file] of imported) {
    expect(tracked.has(file), `${specifier} resolves to ${file}`).toBe(true);
    expect(
      reads(file, inputs),
      `${specifier}: add ${file} to PLUGIN_FOR_APP in scripts/ci-local.ts`,
    ).toBe(true);
  }
});

planTest("every plugin path the app job lists is a tracked file or the start of one", () => {
  for (const input of appInputs().filter((each) => each.startsWith("packages/oc-plugin/")))
    expect(
      [...tracked].some((path) => path.startsWith(input)),
      input,
    ).toBe(true);
});

planTest(
  "a file the jobs' code imports, the root files and the workflow run what reads them",
  () => {
    expect(of("scripts/arktype-preload.ts").plugin).toBe(true);
    expect(of("scripts/test-cache.ts")).toEqual({ plugin: false, app: true });
    for (const path of [
      "package.json",
      "bun.lock",
      ".github/workflows/ci.yml",
      "scripts/bun-version.txt",
    ])
      expect(of(path)).toEqual({ plugin: true, app: true });
  },
);

test("a deleted file still counts for the job that read it", () => {
  expect(of("packages/app/src/removed-long-ago.ts").app).toBe(true);
});
