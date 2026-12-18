import { expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { ArkErrors } from "arktype/runtime";
import { StoredEdge } from "#aot/src/delegation/delegation.schema.js";
import { linkInstalled } from "../test-utils/installed";

const root = resolve(import.meta.dir, "..");
const aot = join(root, "aot");

/** The arktype and @ark files a fresh Bun loads for one import. */
function loaded(specifier: string): string[] {
  const script = `await import(${JSON.stringify(specifier)});
console.log(JSON.stringify(Object.keys(require.cache).filter((k) => /node_modules\\/(arktype|@ark)\\//.test(k))));`;
  const run = Bun.spawnSync([process.execPath, "--no-env-file", "-e", script], {
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (run.exitCode !== 0) throw new Error(run.stderr.toString());
  return JSON.parse(run.stdout.toString());
}

test("prepare emits both packages' precompiled validators from a dependent install", () => {
  const installation = mkdtempSync(join(tmpdir(), "oi-installed-aot-"));
  const modules = join(installation, "node_modules");
  const plugin = join(modules, "opencode-improved");
  const proxy = join(modules, "cc-proxy");
  try {
    mkdirSync(plugin, { recursive: true });
    for (const name of [
      "ark.json",
      "arktype.config.ts",
      "package.json",
      "scripts/aot.ts",
      "src",
      "tsconfig.aot.json",
      "tsconfig.json",
    ]) {
      const target = join(plugin, name);
      mkdirSync(dirname(target), { recursive: true });
      cpSync(join(root, name), target, { recursive: true });
    }
    const ccProxy = dirname(Bun.resolveSync("cc-proxy/package.json", root));
    cpSync(ccProxy, proxy, {
      recursive: true,
      filter: (source) => !/^(?:aot|node_modules)(?:\/|$)/.test(relative(ccProxy, source)),
    });
    linkInstalled(
      modules,
      ["@ark/aot", "@types/bun", "@types/node", "arktype", "typescript-6"],
      root,
    );

    const result = Bun.spawnSync([process.execPath, "--no-env-file", "scripts/aot.ts"], {
      cwd: plugin,
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(result.stderr.toString()).toBe("");
    expect(result.exitCode).toBe(0);
    expect(readFileSync(join(plugin, "aot/src/delegation/settlement.schema.js"), "utf8")).toContain(
      "precompiledForArktype",
    );
    expect(readFileSync(join(proxy, "aot/config/config.schema.js"), "utf8")).toContain(
      "precompiledForArktype",
    );
  } finally {
    rmSync(installation, { recursive: true, force: true });
  }
  // A TypeScript compile of both packages: 20 s of CPU alone, 28 s here at load 80, and past 60 s on a gate
  // that runs several jobs at once.
}, 240_000);

test("the plugin loads arktype/runtime alone, never the parser", () => {
  const runtime = new Set(loaded("arktype/runtime"));
  expect(runtime.size).toBeGreaterThan(0);
  expect(loaded("./src/index.ts").filter((file) => !runtime.has(file))).toEqual([]);
});

test("precompiled modules import arktype/runtime, Node built-ins and each other only", () => {
  const specifiers = readdirSync(aot, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".js"))
    .flatMap((entry) => {
      const file = join(entry.parentPath, entry.name);
      return [...readFileSync(file, "utf8").matchAll(/(?:from|import) "([^"]+)"/g)].map(
        ([, specifier]) => ({ file, specifier: specifier! }),
      );
    });
  expect(specifiers.length).toBeGreaterThan(0);
  const outside = specifiers.filter(({ file, specifier }) =>
    specifier.startsWith(".")
      ? relative(aot, resolve(dirname(file), specifier)).startsWith("..")
      : specifier !== "arktype/runtime" && !specifier.startsWith("node:"),
  );
  expect(outside).toEqual([]);
});

// ArkType keeps one configuration per process and throws on a second, different one. cc-proxy's
// pool loads in this process, and Hoorse's daemon shares the same file.
test("the ArkType configuration is cc-proxy's", () => {
  const cc = dirname(Bun.resolveSync("cc-proxy/package.json", root));
  expect(readFileSync(join(root, "arktype.config.ts"), "utf8")).toBe(
    readFileSync(join(cc, "arktype.config.ts"), "utf8"),
  );
});

test("validators drop undeclared keys from their result, not from the caller's value", () => {
  const edge = {
    version: 1,
    kind: "native",
    parentSessionID: "ses_p",
    messageID: "msg_1",
    callID: "call_1",
    sessionID: "ses_c",
    operationID: "op_1",
    inputDigest: "d",
    inputID: "in_1",
    logicalDepth: 1,
    group: null,
    createdAt: 1,
    junk: 3,
  };
  expect(StoredEdge(edge)).toMatchObject({ sessionID: "ses_c" });
  expect(JSON.stringify(StoredEdge(edge))).not.toContain("junk");
  expect(edge).toHaveProperty("junk", 3);
  // Rows stored with the retired archive flag, or without it, both read as plain edges.
  for (const permanent of [undefined, true, false, null, "true", 1]) {
    const stored = StoredEdge({ ...edge, permanent });
    expect(stored).not.toBeInstanceOf(ArkErrors);
    if (!(stored instanceof ArkErrors)) expect(stored).not.toHaveProperty("permanent");
  }
});
