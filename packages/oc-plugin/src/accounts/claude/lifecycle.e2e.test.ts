import { expect, test } from "bun:test";
import { join } from "node:path";
import { startOpenCode } from "../../../test-utils/opencode";
import { openCodeEnvironment } from "../../../test-utils/opencode";
import { installTestOpenCode, testOpenCodeVersion } from "../../../test-utils/opencode-binary";
import { spawnTestProcess } from "../../../test-utils/opencode-process";
import { startFakeModel } from "../../../test-utils/opencode-model";
import { mkdir, mkdtemp, rm, writeFile, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import { waitFor } from "../../../test-utils/bun";
import { awaitLocationPlugins } from "../../runtime/activation";

interface RoleObservation {
  status: string;
  starts: number;
  activationWarnings: number;
  pid: number;
  argv: string[];
  bunArgv: string[];
  execArgv: string[];
  overridePresentAfter: boolean;
  overridePresentAtImport: boolean;
  problems: { code: string; message: string }[];
}
const prefix = ["bun", "/$bunfs/root/opencode"];
// A Bun 1.5 AOT build names its embedded entry index.ts where the JIT build names it opencode; the arguments after it are the contract.
const entryName = (argv: readonly string[] | undefined) =>
  argv?.map((arg, index) =>
    index === 1 && /^\/\$bunfs\/root\/(opencode|index\.ts)$/.test(arg) ? prefix[1]! : arg,
  );

test.each([
  { role: "serve --service", managed: true, globalFlags: false },
  { role: "plain serve", managed: false, globalFlags: false },
  { role: "serve --service with leading global flags", managed: true, globalFlags: true },
])(
  "pinned OpenCode $role owns the proxy without keeper environment",
  async ({ role, managed, globalFlags }) => {
    const wrapper = globalFlags ? await mkdtemp(join(tmpdir(), "oi-proxy-role-flags-")) : undefined;
    const flags = globalFlags ? ["--log-level", "warn", "--print-logs"] : [];
    let service: Awaited<ReturnType<typeof startOpenCode>> | undefined;
    try {
      let binary: string | undefined;
      if (wrapper) {
        const pinned = (await installTestOpenCode({ version: testOpenCodeVersion() })).binary;
        binary = join(wrapper, "opencode");
        await writeFile(
          binary,
          `#!/bin/sh\nexec ${JSON.stringify(pinned)} ${flags.join(" ")} "$@"\n`,
          { mode: 0o700 },
        );
      }
      service = await startOpenCode({
        binary,
        plugins: [{ package: join(import.meta.dir, "fixtures/proxy-oneshot") }],
        ...(managed ? { managed: true } : { plain: {} }),
      });
      await awaitLocationPlugins({
        base: new URL(`${service.url}/`),
        headers: { authorization: `Basic ${btoa(`opencode:${service.password}`)}` },
        directory: service.directory,
        pluginID: "oneshot-proxy",
      });
      const loaded: RoleObservation = JSON.parse(
        await Bun.file(join(service.root, "plugin-loaded.json")).text(),
      );
      console.log(JSON.stringify({ role, ...loaded }));
      expect(entryName(loaded.argv)).toEqual([
        ...prefix,
        ...flags,
        "serve",
        ...(managed ? ["--service"] : []),
        "--hostname",
        "127.0.0.1",
        "--port",
        managed ? "0" : new URL(service.url).port,
      ]);
      expect(loaded.bunArgv).toEqual(loaded.argv);
      expect(loaded.pid).toBe(service.pid);
      expect(loaded.status).toBe("started");
      expect(loaded.starts).toBe(1);
      expect(loaded.activationWarnings).toBe(0);
      expect(loaded.overridePresentAfter).toBe(false);
      expect(loaded.overridePresentAtImport).toBe(false);
      expect(loaded.problems).toEqual([]);
    } finally {
      await service?.stop();
      if (wrapper) await rm(wrapper, { recursive: true, force: true });
    }
  },
  30_000,
);

test("a real server records an invalid override through native plugin problem storage", async () => {
  const service = await startOpenCode({
    plugins: [{ package: join(import.meta.dir, "fixtures/proxy-oneshot") }],
    plain: { env: { OPENCODE_IMPROVED_CC_PROXY_OWNER: "invalid-private-value" } },
  });
  try {
    await awaitLocationPlugins({
      base: new URL(`${service.url}/`),
      headers: { authorization: `Basic ${btoa(`opencode:${service.password}`)}` },
      directory: service.directory,
      pluginID: "oneshot-proxy",
    });
    const loaded: RoleObservation = JSON.parse(
      await Bun.file(join(service.root, "plugin-loaded.json")).text(),
    );
    expect(loaded.status).toBe("started");
    expect(loaded.starts).toBe(1);
    expect(loaded.overridePresentAtImport).toBe(false);
    expect(loaded.overridePresentAfter).toBe(false);
    expect(loaded.activationWarnings).toBe(1);
    expect(loaded.problems).toHaveLength(1);
    expect(loaded.problems[0]).toMatchObject({
      code: "cc-proxy.owner_override",
      message:
        "cc-proxy: invalid OPENCODE_IMPROVED_CC_PROXY_OWNER; expected 1, 0 or external; using automatic role detection",
    });
    expect(JSON.stringify(loaded.problems)).not.toContain("invalid-private-value");
  } finally {
    await service.stop();
  }
}, 30_000);

test.each(["models", "run"])(
  "pinned OpenCode standalone %s loads config but never attempts ownership",
  async (command) => {
    const root = await mkdtemp(join(tmpdir(), "oi-proxy-oneshot-"));
    const model = startFakeModel({ turns: [{ text: "one-shot completed" }] });
    const env = openCodeEnvironment(root);
    await mkdir(join(root, "config/opencode"), { recursive: true });
    await mkdir(join(root, "tmp"), { recursive: true });
    await Bun.write(
      join(root, "config/opencode/opencode.json"),
      JSON.stringify({
        ...model.config,
        update: "disable",
        plugins: [{ package: join(import.meta.dir, "fixtures/proxy-oneshot") }],
      }),
    );
    const binary = (await installTestOpenCode({ version: testOpenCodeVersion() })).binary;
    const owner = await spawnTestProcess(
      {
        binary,
        args: [
          "--standalone",
          command,
          ...(command === "run" ? ["--model", "hoorse-test/scripted", "one-shot fixture"] : []),
        ],
        stdio: false,
      },
      { cwd: root, env },
    );
    let output = "";
    owner.stdout.on("data", (chunk: Buffer) => {
      output = (output + chunk.toString()).slice(-8000);
    });
    owner.stderr.on("data", (chunk: Buffer) => {
      output = (output + chunk.toString()).slice(-8000);
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const exited = await Promise.race([
        new Promise<number | null>((resolve) => {
          if (owner.owner.exitCode !== null) resolve(owner.owner.exitCode);
          else owner.owner.once("exit", resolve);
        }),
        new Promise<string>((resolve) => {
          timer = setTimeout(() => resolve("still_alive"), 15_000);
        }),
      ]);
      const loaded = await Bun.file(join(root, "plugin-loaded.json"))
        .text()
        .then((value) => JSON.parse(value))
        .catch(() => null);
      console.log(JSON.stringify({ command, exited, ...loaded }));
      if (exited !== 0) throw new Error(`Private one-shot failed: ${String(exited)}\n${output}`);
      expect(entryName(loaded?.argv)).toEqual([...prefix, "serve", "--stdio", "--port", "0"]);
      expect(loaded?.bunArgv).toEqual(loaded.argv);
      expect(loaded?.pid).not.toBe(owner.pid);
      expect(loaded?.status).toBe("off");
      expect(loaded?.starts).toBe(0);
      expect(loaded?.url).toBeUndefined();
      expect(loaded?.activationWarnings).toBe(0);
      expect(loaded?.overridePresentAfter).toBe(false);
      expect(loaded?.overridePresentAtImport).toBe(false);
      expect(loaded?.problems).toEqual([]);
      expect(output).not.toContain("activation failed");
      await expect(access(join(root, "pool/state.sqlite"))).rejects.toThrow();
    } finally {
      clearTimeout(timer);
      await owner.stop();
      await model.stop();
      await rm(root, { recursive: true, force: true });
    }
  },
  30_000,
);

test("native Location eviction retains one proxy, and plugin-service shutdown releases both ports", async () => {
  const service = await startOpenCode({
    plugins: [{ package: join(import.meta.dir, "fixtures/proxy-lifecycle") }],
    plain: { env: { OPENCODE_IMPROVED_CC_PROXY_OWNER: "1" } },
  });
  const call = async (method: string) =>
    (
      await service.client.rpc.call({
        rpcID: "opencode-improved",
        method: `fixture.proxy.${method}`,
        input: {},
        location: { directory: service.directory },
      })
    ).output as {
      starts: number;
      overridePresentAtImport: boolean;
      locations: number;
      port: number;
      pid: number;
      late?: string;
    };
  try {
    const first = await call("state");
    expect(first.starts).toBe(1);
    expect(first.overridePresentAtImport).toBe(false);
    expect(first.pid).toBe(service.pid);
    expect(first.port).not.toBe(7474);
    expect((await fetch(`http://127.0.0.1:${first.port}/cc/v1/health`)).status).toBe(401);
    const inherited = join(service.root, "owner-inheritance.txt");
    await service.client.pty.create({
      command: "/bin/sh",
      args: [
        "-c",
        `printf '%s\\n%s' "\${PATH:+control}" "\${OPENCODE_IMPROVED_CC_PROXY_OWNER-absent}" > ${JSON.stringify(inherited)}`,
      ],
      cwd: service.directory,
      location: { directory: service.directory },
    });
    await waitFor(async () => expect(await Bun.file(inherited).text()).toBe("control\nabsent"), {
      timeout: 5000,
    });
    await service.client.location.reload();
    expect(await call("state")).toEqual({ ...first, locations: 1 });
    expect((await fetch(`http://127.0.0.1:${first.port}/cc/v1/health`)).status).toBe(401);
    expect(await call("shutdown")).toMatchObject({ starts: 1, locations: 1, late: "failed" });
    const replacement = Bun.serve({
      hostname: "127.0.0.1",
      port: first.port,
      fetch: () => new Response(),
    });
    await replacement.stop(true);
  } finally {
    await service.stop();
  }
}, 30_000);
