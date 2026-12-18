import { expect, test } from "bun:test";
import { startOpenCode } from "./test-server";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { stripVTControlCharacters } from "node:util";
import { copyPlugin } from "./fixtures/plugin-copy";
import { waitFor } from "../../test-utils/bun";
import { installTestOpenCode, testOpenCodeVersion } from "../../test-utils/opencode-binary";
import { startService } from "../delegation/fixture-service";
import { callRPC } from "../delegation/fixture-rpc";
import { problemsPlugin } from "../../test-utils/fixtures";
import { awaitLocationPlugins } from "../runtime/activation";

test("the restart-persistent harness activates the plugin and registers its RPC with default Claude options", async () => {
  const service = await startService();
  try {
    await awaitLocationPlugins({
      base: new URL(`${service.url}/`),
      headers: { authorization: `Basic ${btoa(`opencode:${service.password}`)}` },
      directory: service.directory,
    });
    const catalog = await service.client.plugin.list({
      location: { directory: service.directory },
    });
    expect(catalog.data.find(({ id }) => id === "opencode-improved")?.state).toEqual({
      status: "active",
    });
    expect(await callRPC(service, "edges.list", {})).toEqual({
      edges: [],
      currentOperationIDs: [],
    });
  } finally {
    await service.close();
  }
}, 15_000);

test("CLI and TUI attachments use the selected binary and keep its private environment", async () => {
  const selected =
    process.env.HOORSE_TEST_OPENCODE_BIN ??
    (await installTestOpenCode({ version: testOpenCodeVersion() })).binary;
  const root = await mkdtemp(path.join(tmpdir(), "catalog-binary-"));
  const unselected = path.join(root, "unselected-opencode");
  await writeFile(unselected, "#!/bin/sh\nprintf 'unselected test binary\\n'\nexit 42\n", {
    mode: 0o755,
  });
  const ambientHome = path.join(root, "ambient-home");
  const ambientTmp = path.join(root, "ambient-tmp");
  await mkdir(ambientHome);
  await mkdir(ambientTmp);
  const credential = path.join(root, "credential");
  await Bun.write(credential, "sentinel-client-credential");
  const snapshot = path.join(root, "client-environments.jsonl");
  const binary = path.join(root, "selected-opencode");
  await writeFile(
    binary,
    `#!/usr/bin/env python3
import json,os,sys
if "--server" in sys.argv:
    credential=os.environ.get("AWS_SHARED_CREDENTIALS_FILE")
    with open(${JSON.stringify(snapshot)},"a") as output:
        output.write(json.dumps({"home":os.environ.get("HOME"),"tmpdir":os.environ.get("TMPDIR"),"credential":open(credential).read() if credential else None})+"\\n")
os.execv(${JSON.stringify(selected)},[${JSON.stringify(selected)},*sys.argv[1:]])
`,
    { mode: 0o700 },
  );
  const ambient = {
    HOME: ambientHome,
    TMPDIR: ambientTmp,
    AWS_SHARED_CREDENTIALS_FILE: credential,
    HOORSE_TEST_OPENCODE_BIN: unselected,
  };
  const previous = Object.keys(ambient).map((key) => [key, process.env[key]] as const);
  try {
    Object.assign(process.env, ambient);
    expect(await Bun.file(credential).text()).toBe("sentinel-client-credential");
    const server = await startOpenCode({ binary });
    try {
      expect(server.binary).toBe(binary);
      for (const terminal of [false, true]) {
        const client = server.startCli(["--version"], terminal);
        expect((await client.completed)[0]).toBe(0);
        expect(stripVTControlCharacters(client.output())).toContain(
          `opencode v${testOpenCodeVersion()}`,
        );
      }
      const captures = (await Bun.file(snapshot).text())
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      const expected = {
        home: server.root,
        tmpdir: path.join(server.root, "tmp"),
        credential: null,
      };
      expect(captures).toEqual([expected, expected]);
    } finally {
      await server.stop();
    }
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(root, { recursive: true, force: true });
  }
}, 60_000);

test("a plugin copy with only its runtime dependencies installed loads host SDK imports and packaged skills", async () => {
  const plugin = await copyPlugin();
  const server = await startOpenCode({
    config: {
      plugins: [plugin.directory, problemsPlugin],
      agents: { general: { disabled: true }, explore: { disabled: true } },
    },
  });
  try {
    expect((await readdir(plugin.directory)).sort()).toEqual([
      "aot",
      "node_modules",
      "package.json",
      "src",
    ]);
    // The validators' compiler runs from prepare, so it and its types ship with the plugin.
    expect((await readdir(path.join(plugin.directory, "node_modules"))).sort()).toEqual([
      "@ark",
      "@types",
      "arktype",
      "cc-proxy",
      "eventsource-parser",
      "jsonc-parser",
      "typescript",
      "typescript-6",
    ]);
    await waitFor(
      async () =>
        expect((await server.request("/api/plugin")).data).toContainEqual(
          expect.objectContaining({ id: "opencode-improved", state: { status: "active" } }),
        ),
      { timeout: 15_000, interval: 40 },
    );
    const skills = await server.request("/api/skill");
    const skill = skills.data.find((entry: { id: string }) => entry.id === "hoorse");
    expect(skill.path).toBe(path.join(plugin.directory, "src/skills/assets/hoorse/SKILL.md"));
    expect(skill.content).toContain("subagent");
    expect(
      await Bun.file(path.join(path.dirname(skill.path), "references/delegation.md")).text(),
    ).toContain("OpenCode");
    const status = await server.request("/api/rpc/test-problems/list", {
      method: "POST",
      body: '{"input":null}',
    });
    expect(
      status.output.problems.filter((problem: { code: string }) =>
        problem.code.startsWith("delegation."),
      ),
    ).toEqual([]);
  } finally {
    await server.stop();
    await plugin.stop();
  }
}, 60_000);
