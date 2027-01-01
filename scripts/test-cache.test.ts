import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  CACHE_VERSION,
  bundledEntries,
  closureHashOf,
  closureOf,
  greenSummary,
  parseNshSources,
  prepareAppCache,
  deleteStage,
  readBundleMaps,
  readStage,
  recordStage,
  resultKey,
  stageKey,
  watchBundleMaps,
  writeObservation,
  type Observation,
} from "./test-cache";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});
const put = (root: string, files: Record<string, string>) => {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
};

function fixture(): string {
  const root = mkdtempSync(join(tmpdir(), "hoorse-test-cache-"));
  roots.push(root);
  put(root, {
    "package.json": '{"name":"fixture"}\n',
    "bun.lock": "lock 1\n",
    "packages/app/package.json": '{"name":"app"}\n',
    "packages/app/bun.lock": "app lock 1\n",
    "packages/app/tsconfig.json":
      '{"compilerOptions":{"jsx":"preserve","jsxImportSource":"nsh"}}\n',
    "packages/app/nsh.json": '{"name":"app","version":"1"}\n',
    "packages/app/nsh.lock": "nsh lock 1\n",
    "packages/app/theme.json": '{"dark":{}}\n',
    "packages/app/scripts/precompile-protocol.mjs": "// precompile\n",
    "packages/app/assets/icon.svg": "<svg>1</svg>\n",
    "packages/app/src/shared/leaf.ts": "export const leaf = 1;\n",
    "packages/app/src/a/useA.ts":
      'import { leaf } from "../shared/leaf";\nexport const a = leaf + 1;\n',
    "packages/app/src/a/EntryA.tsx": 'import { a } from "./useA";\nexport const view = () => a;\n',
    "packages/app/src/a/a.test.tsx": 'import { a } from "./useA";\nexport const check = a;\n',
    "packages/app/src/b/b.test.tsx":
      'import { leaf } from "../shared/leaf";\nexport const check = leaf;\n',
    "packages/app/src/c/useC.ts": "export const c = 3;\n",
    "packages/app/src/c/EntryC.tsx": 'import { c } from "./useC";\nexport const view = () => c;\n',
    "packages/app/src/c/c.test.tsx": 'import { c } from "./useC";\nexport const check = c;\n',
    "packages/app/src/d/EntryD.tsx":
      'import icon from "../../assets/icon.svg";\nexport const view = () => icon;\n',
    "packages/app/src/d/d.test.tsx":
      'import icon from "../../assets/icon.svg";\nexport const check = icon;\n',
    "packages/app/src/e/useE.ts": "export const e = 5;\n",
    "packages/app/src/e/e.test.tsx": 'export const load = () => import("./useE");\n',
    "packages/app/src/f/useR.ts": "export const r = 6;\n",
    "packages/app/src/f/f.test.tsx": 'export const load = () => require("./useR");\n',
    "packages/app/src/g/g.test.tsx": "export const load = (name: string) => import(name);\n",
    "packages/app/src/h/h.test.tsx": "export const load = (name: string) => require(name);\n",
    "packages/app/src/i/i.test.tsx": 'export const glob = import.meta.glob("./*.ts");\n',
    "packages/app/src/j/j.test.tsx":
      'import { missing } from "./missing";\nexport const check = missing;\n',
    "packages/app/src/k/k.test.tsx":
      "// loaded with import(name) in a comment\nexport const k = 1;\n",
    "packages/app/src/l/l.test.tsx":
      "class K { import(...names: string[]) { return names; } require(...keys: string[]) { return keys; } }\nexport const l = K;\n",
    "packages/app/src/extra/data.txt": "one\n",
    "packages/app/src/testing/harness.ts": "export const harness = 1;\n",
    "packages/app/src/core/fixtures/f.ts": "export const fixture = 1;\n",
    "packages/app/native/x/Cargo.toml": '[package]\nname = "x"\n',
    "packages/app/native/x/Cargo.lock": "version = 3\n",
    "packages/app/ext/y/Cargo.toml": '[package]\nname = "y"\n',
    "packages/app/ext/y/Cargo.lock": "version = 3\n",
    "packages/protocol/package.json": '{"name":"protocol"}\n',
    "packages/protocol/arktype.config.js": "export default {};\n",
    "packages/protocol/src/guards.ts": "export const guards = 1;\n",
    "packages/app/node_modules/pkg/a.js": "export const a = 1;\n",
  });
  const aot = "a".repeat(64);
  mkdirSync(join(root, "packages/protocol/aot"), { recursive: true });
  mkdirSync(join(root, "packages/protocol/aot", aot), { recursive: true });
  writeFileSync(join(root, "packages/protocol/aot", aot, "index.js"), "export {};\n");
  symlinkSync(aot, join(root, "packages/protocol/aot/nsh"));
  return root;
}

const app = (root: string) => join(root, "packages/app");
const cacheFor = async (
  root: string,
  o: {
    target?: string;
    nshVersion?: string;
    nshSha?: string;
    noCache?: boolean;
    env?: NodeJS.ProcessEnv;
  } = {},
) =>
  prepareAppCache({
    repoRoot: root,
    appDir: app(root),
    target: o.target ?? "headless",
    nshVersion: o.nshVersion ?? "nsh 0.9.0 (aaaaaaa nightly 2026-12-14)",
    nshSha: o.nshSha ?? "nshsha1",
    sha: "sha-one",
    host: "testhost",
    noCache: o.noCache,
    env: {
      HOORSE_TEST_RESULTS_SHARED: "off",
      HOORSE_TEST_CACHE_DIR: join(root, ".test-cache"),
      ...o.env,
    },
  });

async function observe(
  cache: Awaited<ReturnType<typeof cacheFor>>,
  file: string,
  entries: string[] = [],
  sources: string[] = [],
  unresolved: string[] = [],
) {
  const closure = await closureOf(cache.repoRoot, [join(app(cache.repoRoot), file)]);
  if (!closure) throw new Error("fixture test does not bundle: " + file);
  const testClosureHash = await closureHashOf(cache.repoRoot, closure);
  if (!testClosureHash) throw new Error("no closure hash for " + file);
  const obs: Observation = {
    version: CACHE_VERSION,
    file,
    target: cache.target,
    testClosureHash,
    nshVersion: cache.nshVersion,
    entries,
    sources,
    unresolved,
    at: new Date().toISOString(),
  };
  writeObservation(cache.dir, cache.target, file, obs);
  return obs;
}
const fingerprint = (
  lookup: Awaited<ReturnType<Awaited<ReturnType<typeof cacheFor>>["lookup"]>>,
) =>
  lookup.kind === "cached"
    ? "cached:" + lookup.entry.key
    : (lookup.state.key ?? "none:" + (lookup.state.testClosureHash ?? "null"));

describe("content-addressed test cache", () => {
  test("1. a leaf change invalidates exactly its dependent test files", async () => {
    const root = fixture();
    const cache = await cacheFor(root);
    const entriesByFile: Record<string, string[]> = {
      "src/a/a.test.tsx": ["packages/app/src/a/EntryA.tsx"],
      "src/b/b.test.tsx": [],
      "src/c/c.test.tsx": ["packages/app/src/c/EntryC.tsx"],
    };
    for (const [file, entries] of Object.entries(entriesByFile))
      await observe(cache, file, entries);
    const before = Object.fromEntries(
      await Promise.all(
        ["src/a/a.test.tsx", "src/b/b.test.tsx", "src/c/c.test.tsx"].map(async (f) => [
          f,
          fingerprint(await cache.lookup(f)),
        ]),
      ),
    );
    writeFileSync(join(app(root), "src/shared/leaf.ts"), "export const leaf = 2;\n");
    const after = Object.fromEntries(
      await Promise.all(
        ["src/a/a.test.tsx", "src/b/b.test.tsx", "src/c/c.test.tsx"].map(async (f) => [
          f,
          fingerprint(await cache.lookup(f)),
        ]),
      ),
    );
    expect(after["src/a/a.test.tsx"]).not.toBe(before["src/a/a.test.tsx"]);
    expect(after["src/b/b.test.tsx"]).not.toBe(before["src/b/b.test.tsx"]);
    expect(after["src/c/c.test.tsx"]).toBe(before["src/c/c.test.tsx"]);
  });

  test("2. an entry change invalidates only its opener; a changed test closure discards stale observation", async () => {
    const root = fixture();
    const cache = await cacheFor(root);
    await observe(cache, "src/a/a.test.tsx", ["packages/app/src/a/EntryA.tsx"]);
    await observe(cache, "src/c/c.test.tsx", ["packages/app/src/c/EntryC.tsx"]);
    const a0 = fingerprint(await cache.lookup("src/a/a.test.tsx"));
    const c0 = fingerprint(await cache.lookup("src/c/c.test.tsx"));
    writeFileSync(
      join(app(root), "src/a/EntryA.tsx"),
      'import { a } from "./useA"; export const view = () => a * 2;\n',
    );
    expect(fingerprint(await cache.lookup("src/a/a.test.tsx"))).not.toBe(a0);
    expect(fingerprint(await cache.lookup("src/c/c.test.tsx"))).toBe(c0);
    // Changing the test file itself makes its observation stale: it runs without a key until re-observed.
    writeFileSync(
      join(app(root), "src/a/a.test.tsx"),
      'import { a } from "./useA"; export const check = a + 1;\n',
    );
    const stale = await cache.lookup("src/a/a.test.tsx");
    expect(stale.kind).toBe("run");
    expect(stale.state.key).toBeUndefined();
    expect(stale.state.obs).toBeUndefined();
  });

  test("3. changing an imported asset invalidates only its importer", async () => {
    const root = fixture();
    const cache = await cacheFor(root);
    await observe(cache, "src/d/d.test.tsx");
    await observe(cache, "src/c/c.test.tsx");
    const d0 = fingerprint(await cache.lookup("src/d/d.test.tsx"));
    const c0 = fingerprint(await cache.lookup("src/c/c.test.tsx"));
    writeFileSync(join(app(root), "assets/icon.svg"), "<svg>2</svg>\n");
    expect(fingerprint(await cache.lookup("src/d/d.test.tsx"))).not.toBe(d0);
    expect(fingerprint(await cache.lookup("src/c/c.test.tsx"))).toBe(c0);
  });

  test("4. global inputs invalidate every app test", async () => {
    const root = fixture();
    const cache = await cacheFor(root);
    await observe(cache, "src/c/c.test.tsx");
    await observe(cache, "src/a/a.test.tsx", ["packages/app/src/a/EntryA.tsx"]);
    const keys = async () => {
      const fresh = await cacheFor(root);
      return [
        fingerprint(await fresh.lookup("src/c/c.test.tsx")),
        fingerprint(await fresh.lookup("src/a/a.test.tsx")),
      ];
    };
    const base = await keys();
    for (const [path, text, restore] of [
      ["theme.json", '{"dark":{"new":true}}\n', '{"dark":{}}\n'],
      ["nsh.json", '{"name":"app","version":"2"}\n', '{"name":"app","version":"1"}\n'],
      ["native/x/Cargo.toml", '[package]\nname = "x2"\n', '[package]\nname = "x"\n'],
      ["src/core/fixtures/f.ts", "export const fixture = 2;\n", "export const fixture = 1;\n"],
      ["src/testing/harness.ts", "export const harness = 2;\n", "export const harness = 1;\n"],
    ] as const) {
      writeFileSync(join(app(root), path), text);
      expect(await keys()).not.toEqual(base);
      writeFileSync(join(app(root), path), restore);
      expect(await keys()).toEqual(base);
    }
    // Protocol AOT generation digest is a global input too.
    const next = "b".repeat(64);
    mkdirSync(join(root, "packages/protocol/aot", next), { recursive: true });
    writeFileSync(join(root, "packages/protocol/aot", next, "index.js"), "export {};\n");
    rmSync(join(root, "packages/protocol/aot/nsh"));
    symlinkSync(next, join(root, "packages/protocol/aot/nsh"));
    expect(await keys()).not.toEqual(base);
  });

  test("5. tool versions, nsh build, target and platform change every key", () => {
    const base = {
      target: "headless",
      nshVersion: "nsh 0.9.0 (aaaaaaa nightly 2026-12-14)",
      nshSha: "a",
      bunVersion: "1.4.4",
      nodeVersion: "26.15.1",
      platform: "darwin",
      arch: "arm64",
      globalsHash: "g",
      testClosureHash: "c",
      sourcesHash: "s",
    };
    const key = resultKey(base);
    for (const change of [
      { target: "web" },
      { target: "android:phone:411" },
      { target: "ios:ipad:model" },
      { nshVersion: "nsh 0.9.0 (bbbbbbb nightly 2026-12-14)" },
      { nshSha: "b" },
      { bunVersion: "1.4.5" },
      { nodeVersion: "22.23.5" },
      { platform: "linux" },
      { arch: "x64" },
      { globalsHash: "g2" },
      { testClosureHash: "c2" },
      { sourcesHash: "s2" },
    ] as const)
      expect(resultKey({ ...base, ...change })).not.toBe(key);
    expect(resultKey(base)).toBe(key);
  });

  test("5b. the default Bun in a key is the running version", () => {
    const { bunVersion: _pinned, ...rest } = {
      target: "headless",
      nshVersion: "nsh 0.9.0 (aaaaaaa nightly 2026-12-14)",
      bunVersion: "",
      nodeVersion: "26.15.1",
      platform: "darwin",
      arch: "arm64",
      globalsHash: "g",
      testClosureHash: "c",
    };
    expect(resultKey(rest)).toBe(resultKey({ ...rest, bunVersion: Bun.version }));
  });

  test("6. dynamic imports widen; non-literal or unresolvable constructs fail closed", async () => {
    const root = fixture();
    const cache = await cacheFor(root);
    // Literal dynamic import() and require() are in the closure and invalidate when their target changes.
    for (const [file, target, entry] of [
      ["src/e/e.test.tsx", "packages/app/src/e/useE.ts", "useE.ts"],
      ["src/f/f.test.tsx", "packages/app/src/f/useR.ts", "useR.ts"],
    ] as const) {
      const closure = await closureOf(root, [join(app(root), file)]);
      expect(closure?.inputs).toContain(target);
      await observe(cache, file);
      const before = fingerprint(await cache.lookup(file));
      const original = readFileSync(join(root, target), "utf8");
      writeFileSync(join(root, target), original + "// changed\n");
      expect(fingerprint(await cache.lookup(file))).not.toBe(before);
      writeFileSync(join(root, target), original);
      expect(await closureOf(root, [join(app(root), file)])).not.toBeNull();
      void entry;
    }
    for (const file of [
      "src/g/g.test.tsx",
      "src/h/h.test.tsx",
      "src/i/i.test.tsx",
      "src/j/j.test.tsx",
    ]) {
      const lookup = await cache.lookup(file);
      expect(lookup.kind).toBe("uncacheable");
      expect(lookup.state.key).toBeUndefined();
    }
    expect(await closureOf(root, [join(app(root), "src/j/j.test.tsx")])).toBeNull();
    // Comments and class methods named import/require are not dynamic calls.
    for (const file of ["src/k/k.test.tsx", "src/l/l.test.tsx"]) {
      const lookup = await cache.lookup(file);
      expect(lookup.kind).toBe("run");
      expect(lookup.state.key).toBeUndefined();
    }
  });

  test("7. observed NSH sources widen the key even when Bun's closure misses them", async () => {
    const root = fixture();
    const cache = await cacheFor(root);
    await observe(cache, "src/c/c.test.tsx", [], ["packages/app/src/extra/data.txt"], ["nsh/test"]);
    const before = fingerprint(await cache.lookup("src/c/c.test.tsx"));
    writeFileSync(join(app(root), "src/extra/data.txt"), "two\n");
    const after = await cache.lookup("src/c/c.test.tsx");
    expect(fingerprint(after)).not.toBe(before);
    // A missing observed file invalidates too (fail closed, no stale hit).
    rmSync(join(app(root), "src/extra/data.txt"));
    const missing = await cache.lookup("src/c/c.test.tsx");
    expect(missing.kind).toBe("run");
    expect(missing.state.key).toBeUndefined();
  });

  test("8. keys do not depend on the absolute worktree path", async () => {
    const a = fixture();
    const b = fixture();
    const ca = await cacheFor(a);
    const cb = await cacheFor(b);
    for (const file of ["src/a/a.test.tsx", "src/c/c.test.tsx"]) {
      await observe(ca, file, file.startsWith("src/a/") ? ["packages/app/src/a/EntryA.tsx"] : []);
      await observe(cb, file, file.startsWith("src/a/") ? ["packages/app/src/a/EntryA.tsx"] : []);
      const la = await ca.lookup(file);
      const lb = await cb.lookup(file);
      expect(la.state.key).toBeDefined();
      expect(lb.state.key).toBe(la.state.key);
      expect(la.state.testClosureHash).toBe(lb.state.testClosureHash);
    }
    const ga = ca.globals;
    expect(ga).toBe(cb.globals);
  });

  test("8b. a release's own version number leaves the globals alone; any other pin does not", async () => {
    const root = fixture();
    const write = (own: string, build: number, crate: string, dependency: string) => {
      const pins = `{\n  "version": "${own}",\n  "dependencies": {\n    "@hoorse/client": "${own}",\n    "x": "${dependency}"\n  }\n}\n`;
      writeFileSync(join(root, "packages/protocol/package.json"), pins);
      writeFileSync(
        join(root, "bun.lock"),
        `{\n  "workspaces": {\n    "packages/cli": {\n      "version": "${own}",\n      "dependencies": {\n        "@hoorse/client": "${own}"\n      }\n    }\n  }\n}\n`,
      );
      writeFileSync(
        join(app(root), "nsh.json"),
        `{\n  "version": "${own}",\n  "build": ${build},\n  "crates": {\n    "a": {\n      "version": "${crate}"\n    }\n  }\n}\n`,
      );
    };
    const globals = async () => (await cacheFor(root)).globals;
    write("0.1.12", 101120999, "0.12.0", "1.0.0");
    const before = await globals();
    write("0.1.13", 101130999, "0.12.0", "1.0.0");
    expect(await globals()).toBe(before);
    write("0.1.13", 101130999, "0.12.1", "1.0.0");
    expect(await globals()).not.toBe(before);
    write("0.1.13", 101130999, "0.12.0", "1.0.1");
    expect(await globals()).not.toBe(before);
  });

  test("9. NSH bundle maps and bundled lines give the observation", async () => {
    const root = fixture();
    const build = join(app(root), ".nsh/test/build/4242-0");
    mkdirSync(build, { recursive: true });
    writeFileSync(
      join(build, "1.js.map"),
      JSON.stringify({
        sources: ["src/c/EntryC.tsx", "src/c/useC.ts", "nsh/test", "node_modules/pkg/a.js"],
      }),
    );
    const parsed = readBundleMaps(app(root), root, 4242);
    expect(parsed?.sources).toContain("packages/app/src/c/EntryC.tsx");
    expect(parsed?.sources).toContain("packages/app/src/c/useC.ts");
    expect(parsed?.unresolved).toEqual([]);
    expect(readBundleMaps(app(root), root, 9999)).toBeNull();
    const live = watchBundleMaps(app(root), root, 4242, 10);
    expect(live.stop()?.sources).toContain("packages/app/src/c/useC.ts");
    expect(watchBundleMaps(app(root), root, 9999, 10).stop()).toBeNull();
    expect(
      bundledEntries(
        "✓ bundled src/c/EntryC.tsx (123 B in 4.5 ms)\n✓ 1 test: 1 passed, 0 failed (0.1s)\n",
        app(root),
        root,
      ),
    ).toEqual(["packages/app/src/c/EntryC.tsx"]);
    expect(
      parseNshSources(
        ["src/c/EntryC.tsx", "nsh/test", ".nsh/test/build/1/x.js", "src/c/useC.ts"],
        app(root),
        root,
      ),
    ).toEqual({
      sources: ["packages/app/src/c/EntryC.tsx", "packages/app/src/c/useC.ts"],
      unresolved: [],
    });
  });

  test("9b. 'Bundled' lines name the entries, the test's own bundle is no entry, and a ?url import is an input", async () => {
    const root = fixture();
    const build = join(app(root), ".nsh/test/build/4243-0");
    mkdirSync(build, { recursive: true });
    writeFileSync(
      join(build, "1.js.map"),
      JSON.stringify({ file: "c.test.tsx.run.js", sources: ["../../../../src/c/c.test.tsx"] }),
    );
    expect(readBundleMaps(app(root), root, 4243)).toBeNull();
    expect(watchBundleMaps(app(root), root, 4243, 10).stop()).toBeNull();
    writeFileSync(
      join(build, "2.js.map"),
      JSON.stringify({ file: "EntryC.js", sources: ["useC.ts", "EntryC.tsx"] }),
    );
    expect(readBundleMaps(app(root), root, 4243)?.files).toBe(1);
    expect(watchBundleMaps(app(root), root, 4243, 10).stop()?.files).toBe(1);
    const line = "✓ Bundled src/c/EntryC.tsx (123 B in 4.5 ms)\n";
    expect(bundledEntries(line, app(root), root)).toEqual(["packages/app/src/c/EntryC.tsx"]);

    writeFileSync(join(app(root), "src/c/font.woff2"), "font");
    writeFileSync(
      join(app(root), "src/c/fonts.ts"),
      'import font from "./font.woff2?url";\nexport const url = font;\n',
    );
    const closure = await closureOf(root, [join(app(root), "src/c/fonts.ts")]);
    expect(closure?.inputs).toEqual([
      "packages/app/src/c/font.woff2",
      "packages/app/src/c/fonts.ts",
    ]);
  });

  test("9c. a run that bundled something its output does not name is not cached", async () => {
    const root = fixture();
    const cache = await cacheFor(root);
    const file = "src/a/a.test.tsx";
    const { state } = await cache.lookup(file);
    const stderr = "✓ Built src/a/EntryA.tsx\n✓ 1 test: 1 passed, 0 failed (0.1s)\n";
    const maps = { sources: ["packages/app/src/a/EntryA.tsx"], unresolved: [] };
    expect(
      await cache.green(file, state, { pid: 1, stdout: "", stderr, ms: 1, maps }),
    ).toBeUndefined();
    expect((await cache.lookup(file)).kind).toBe("run");
  });

  test("9d. an observation from another cache version is not used", async () => {
    const root = fixture();
    const cache = await cacheFor(root);
    const file = "src/a/a.test.tsx";
    const obs = await observe(cache, file);
    expect((await cache.lookup(file)).state.obs).toBeDefined();
    writeObservation(cache.dir, cache.target, file, { ...obs, version: "test-cache-0" });
    expect((await cache.lookup(file)).state.obs).toBeUndefined();
  });

  test("10. green is cached with its SHA; a red on the same key deletes the green and logs a flake; reds are never stored", async () => {
    const root = fixture();
    const cache = await cacheFor(root);
    const file = "src/c/c.test.tsx";
    await observe(cache, file);
    const l1 = await cache.lookup(file);
    expect(l1.kind).toBe("run");
    expect(greenSummary("✓ 1 test: 1 passed, 0 failed (0.1s)\n")).toEqual({ tests: 1 });
    expect(greenSummary("✗ 1 test: 0 passed, 1 failed (0.1s)\n")).toBeNull();
    // A failing summary stores nothing, even with exit code 0 text.
    expect(
      await cache.green(file, l1.state, {
        pid: 999999,
        stdout: "✗ 1 test: 0 passed, 1 failed (0.1s)\n",
        stderr: "",
        ms: 5,
      }),
    ).toBeUndefined();
    expect((await cache.lookup(file)).kind).toBe("run");
    // Green on the same key stores the result and the next lookup is a hit naming the SHA.
    // NSH writes the summary to stderr; green combines both streams.
    const saved = await cache.green(file, l1.state, {
      pid: 999999,
      stdout: "",
      stderr: "✓ 1 test: 1 passed, 0 failed (0.1s)\n",
      ms: 5,
    });
    expect(saved?.key).toBe(l1.state.key);
    expect(saved?.sha).toBe("sha-one");
    const hit = await cache.lookup(file);
    expect(hit.kind).toBe("cached");
    if (hit.kind === "cached") {
      expect(hit.entry.sha).toBe("sha-one");
      expect(hit.entry.tests).toBe(1);
    }
    // A red on that identical key deletes the green and writes flakes.log with file, key, SHA, host and failure.
    cache.red(file, l1.state, {
      stdout: "✗ src/c/c.test.tsx › boom\n",
      stderr: "error: boom happened\n",
    });
    const after = await cache.lookup(file);
    expect(after.kind).toBe("run");
    const flakes = readFileSync(cache.flakesLog, "utf8");
    expect(flakes).toContain(file);
    expect(flakes).toContain(l1.state.key!);
    expect(flakes).toContain("sha-one");
    expect(flakes).toContain("testhost");
    expect(flakes).toContain("boom");
    // Red with no existing green never writes a result.
    const file2 = "src/a/a.test.tsx";
    await observe(cache, file2, ["packages/app/src/a/EntryA.tsx"]);
    const l2 = await cache.lookup(file2);
    cache.red(file2, l2.state, { stdout: "✗ nope\n", stderr: "error: nope\n" });
    expect((await cache.lookup(file2)).kind).toBe("run");
  });

  test("11. nsh check stage key covers app, protocol and toolchain inputs; a stored green is read and deleted", async () => {
    const root = fixture();
    const other = fixture();
    const env = {
      ...process.env,
      HOORSE_CACHE_DIR: join(root, ".stage-cache"),
      HOORSE_TEST_CACHE_DIR: join(root, ".stage-cache"),
    };
    const nshVersion = "nsh 0.9.0 (aaaaaaa nightly 2026-12-14)";
    const key = await stageKey("nsh check", root, { nshVersion, env });
    expect(await stageKey("nsh check", other, { nshVersion, env })).toBe(key);
    expect(
      await stageKey("nsh check", root, {
        nshVersion: "nsh 0.9.0 (bbbbbbb nightly 2026-12-14)",
        env,
      }),
    ).not.toBe(key);
    for (const [path, text] of [
      ["packages/app/src/a/useA.ts", "export const a = 99;\n"],
      ["packages/app/native/x/Cargo.toml", '[package]\nname = "changed"\n'],
      ["packages/protocol/src/guards.ts", "export const guards = 9;\n"],
    ] as const) {
      const original = readFileSync(join(root, path), "utf8");
      writeFileSync(join(root, path), text);
      expect(await stageKey("nsh check", root, { nshVersion, env })).not.toBe(key);
      writeFileSync(join(root, path), original);
    }
    expect(await stageKey("nsh check", root, { nshVersion, env })).toBe(key);
    // nsh check generates .nsh/tsconfig.json itself: it is not part of the nsh check key.
    mkdirSync(join(app(root), ".nsh"), { recursive: true });
    writeFileSync(join(app(root), ".nsh/tsconfig.json"), "{}");
    expect(await stageKey("nsh check", root, { nshVersion, env })).toBe(key);
    expect(readStage("nsh check", key, env)).toBeUndefined();
    const saved = recordStage("nsh check", { key, sha: "sha-one", ms: 1234 }, env);
    expect(saved.sha).toBe("sha-one");
    expect(readStage("nsh check", key, env)).toEqual(saved);
    deleteStage("nsh check", key, env);
    expect(readStage("nsh check", key, env)).toBeUndefined();
  });

  test("12. the cached lookup path validates stored input lists and refreshes when an entry gains an import", async () => {
    const root = fixture();
    const cache = await cacheFor(root);
    const file = "src/a/a.test.tsx";
    const greenOut =
      "✓ bundled src/a/EntryA.tsx (1 B in 1 ms)\n✓ 1 test: 1 passed, 0 failed (0.1s)\n";
    const maps = { sources: ["packages/app/src/a/EntryA.tsx"], unresolved: [] };
    const l1 = await cache.lookup(file);
    expect(l1.kind).toBe("run");
    const e1 = await cache.green(file, l1.state, {
      pid: 1,
      stdout: "",
      stderr: greenOut,
      ms: 1,
      maps,
    });
    expect(e1).toBeDefined();
    const hit = await cache.lookup(file);
    expect(hit.kind).toBe("cached");
    if (hit.kind === "cached") expect(hit.entry.key).toBe(e1!.key);
    expect(hit.state.obs?.sourcePaths).toContain("packages/app/src/a/EntryA.tsx");
    // An entry gains a new import: the source list is refreshed and the key changes.
    writeFileSync(join(app(root), "src/a/extra.ts"), "export const extra = 1;\n");
    writeFileSync(
      join(app(root), "src/a/EntryA.tsx"),
      'import { a } from "./useA";\nimport { extra } from "./extra";\nexport const view = () => a + extra;\n',
    );
    const changed = await cache.lookup(file);
    expect(changed.kind).toBe("run");
    expect(changed.state.key).toBeDefined();
    expect(changed.state.key).not.toBe(e1!.key);
    expect(changed.state.obs?.sourcePaths).toContain("packages/app/src/a/extra.ts");
    const e2 = await cache.green(file, changed.state, {
      pid: 1,
      stdout: "",
      stderr: greenOut,
      ms: 1,
      maps,
    });
    expect(e2).toBeDefined();
    const hit2 = await cache.lookup(file);
    expect(hit2.kind).toBe("cached");
    // Changing the newly imported module invalidates the key.
    writeFileSync(join(app(root), "src/a/extra.ts"), "export const extra = 2;\n");
    const changed2 = await cache.lookup(file);
    expect(changed2.kind).toBe("run");
    expect(changed2.state.key).not.toBe(e2!.key);
  });
});

test("13. nsh.lock's generated dir does not change a stage key; its pin does", async () => {
  const root = fixture();
  const env = {
    ...process.env,
    HOORSE_CACHE_DIR: join(root, ".cache"),
    HOORSE_TEST_CACHE_DIR: join(root, ".cache"),
  };
  const version = "nsh 0.9.0 (fa13dbd nightly 2026-12-14)";
  const lock = {
    version: 2,
    packages: [
      {
        name: "nsh-extra",
        version: "0.9.0",
        source:
          "git+https://github.com/longbridge/nsh?rev=fa13dbd1b3f3ce343a3e8a2279bb058d52869c13",
        commit: "fa13dbd1b3f3ce343a3e8a2279bb058d52869c13",
        dir: "github.com/longbridge/nsh/fa13dbd1b3f3/crates/nsh-extra",
        module: "nsh-extra",
      },
    ],
  };
  const write = () => writeFileSync(join(app(root), "nsh.lock"), JSON.stringify(lock));
  write();
  const key = await stageKey("nsh check", root, { nshVersion: version, env });
  lock.packages[0].dir = "github.com/longbridge/nsh/0.9.0/crates/nsh-extra";
  write();
  expect(await stageKey("nsh check", root, { nshVersion: version, env })).toBe(key);
  lock.packages[0].commit = "aaaaaaa";
  write();
  expect(await stageKey("nsh check", root, { nshVersion: version, env })).not.toBe(key);
});
