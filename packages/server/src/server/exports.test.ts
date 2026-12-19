import { expect, test } from "bun:test";

// Keep the emitted dependency tree intact: production runs unbundled modules,
// so tree-shaking must not hide the cost of an unused re-export.
test.each([
  ["daemon control", "@hoorse/server/daemon-control"],
  ["configuration without the session admission resolver", "@hoorse/server/configuration"],
])("%s does not load the daemon runtime or wire schemas", async (_name, entry) => {
  const inputs = await runtimeDependencies(entry);
  expect(inputs.filter((file) => /\/(?:bootstrap|messages)\.[jt]s$/.test(file))).toEqual([]);
});

test("CLI command registration does not load the daemon implementation", async () => {
  const inputs = await runtimeDependencies("../../../cli/src/cli.ts");
  expect(
    inputs.filter((file) => /\/(?:bootstrap|agent-manager|session)\.[jt]s$/.test(file)),
  ).toEqual([]);
});

async function runtimeDependencies(entry: string): Promise<string[]> {
  const { fileURLToPath } = await import("node:url");
  const nodePath = await import("node:path");
  const virtualEntry = fileURLToPath(new URL("./dependency-entry.ts", import.meta.url));
  const specifier = entry.startsWith("@") ? entry : fileURLToPath(new URL(entry, import.meta.url));
  const result = await Bun.build({
    entrypoints: [virtualEntry],
    files: { [virtualEntry]: `import ${JSON.stringify(specifier)};` },
    metafile: true,
    treeShaking: false,
    target: "bun",
    // Server unit CI builds dependency workspaces, then tests server source.
    conditions: ["source"],
    format: "esm",
    plugins: [
      {
        name: "external-vendors",
        setup(builder) {
          builder.onResolve({ filter: /^[^./]/ }, ({ path }) => {
            if (!nodePath.isAbsolute(path) && !path.startsWith("@hoorse/")) {
              return { path, external: true };
            }
            return undefined;
          });
        },
      },
    ],
  });
  expect(result.success).toBe(true);
  if (!result.metafile) throw new Error("Missing Bun build metafile");
  const inputs = Object.keys(result.metafile.inputs);
  expect(inputs.length).toBeGreaterThan(1);
  return inputs;
}
