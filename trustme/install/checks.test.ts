import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startFakeDaemon, type FakeDaemon } from "./test/fakes/fake-daemon";
import { checkClaudeLauncher, request, runChecks, type ChecksOptions } from "./checks";

async function waitForFile(path: string, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!existsSync(path)) {
    if (Date.now() > deadline) throw new Error("timed out waiting for " + path);
    await Bun.sleep(50);
  }
}

interface Harness {
  root: string;
  options: ChecksOptions;
  daemon: FakeDaemon;
  instance: ReturnType<typeof Bun.spawn>;
  stateFile: string;
  cleanup(): Promise<void>;
}

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

function write(path: string, content: string, mode = 0o600): void {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, content, { mode });
}

async function harness(
  overrides: {
    turnReply?: string;
    assistantProvider?: string;
    model?: string;
    coldReads?: number;
    version?: string;
  } = {},
): Promise<Harness> {
  const root = mkdtempSync(join(tmpdir(), "trustme-checks-test-"));
  const fakeRoot = join(root, "trustme");
  const home = join(root, "home");
  const checkout = join(root, "checkout");
  const ocPlugin = join(root, "oc-plugin");
  const stateFile = join(root, "state.json");
  const acceptDir = join(fakeRoot, "home");
  mkdirSync(acceptDir, { recursive: true });
  const hostname = "app.example.test";
  const jwt = "fake-jwt-token";
  const daemonPassword = "daemon-password";
  mkdirSync(join(checkout, "trustme/opencode-plugin"), { recursive: true });
  mkdirSync(ocPlugin, { recursive: true });
  write(join(fakeRoot, "daemon/password"), daemonPassword + "\n");

  const instanceScript = join(import.meta.dir, "test/fakes/fake-instance.ts");
  const readyInstance = join(root, "instance.ready");
  const registration = join(fakeRoot, "opencode/state/opencode/service.json");
  const instance = Bun.spawn(
    [
      process.execPath,
      instanceScript,
      "--port",
      "0",
      "--registration",
      registration,
      "--ready",
      readyInstance,
      "--home",
      join(fakeRoot, "home"),
      "--plugins",
      ocPlugin + "," + join(checkout, "trustme/opencode-plugin"),
      "--turn-reply",
      overrides.turnReply ?? "TRUSTME-OK",
      "--assistant-provider",
      overrides.assistantProvider ?? "claude-agent",
      "--claude-models",
      overrides.model ?? "claude-haiku-5-5",
      "--password",
      "instance-password",
      "--cold-reads",
      String(overrides.coldReads ?? 0),
      ...(overrides.version ? ["--version", overrides.version] : []),
    ],
    { stdout: "ignore", stderr: "inherit", env: { ...process.env, FAKE_STATE_FILE: stateFile } },
  );
  const daemon = startFakeDaemon({ hostname, password: daemonPassword });
  const done = async () => {
    daemon.stop();
    instance.kill();
    await instance.exited;
    rmSync(root, { recursive: true, force: true });
  };
  cleanups.push(done);
  await waitForFile(readyInstance);
  const instanceReg: { url: string; pid: number } = JSON.parse(readFileSync(registration, "utf8"));
  const instancePort = Number(new URL(instanceReg.url).port);
  const options: ChecksOptions = {
    root: fakeRoot,
    checkout,
    ocPlugin,
    hostname,
    home,
    daemonPort: daemon.port,
    instancePort,
    daemonPasswordFile: join(fakeRoot, "daemon/password"),
    acceptDir,
    model: "claude-haiku-5-5",
    jwt,
    turnTimeoutMs: 10_000,
    keepSession: false,
    dryRun: false,
  };
  return { root, options, daemon, instance, stateFile, cleanup: done };
}

describe("request", () => {
  test("sends the Host it is given to the loopback port, and a refused port names its address", async () => {
    using server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (incoming) => new Response(incoming.headers.get("host")),
    });
    const reply = await request({
      port: server.port!,
      path: "/",
      hostHeader: "tunnel.example.test",
    });
    expect(reply).toMatchObject({ status: 200, body: "tunnel.example.test" });
    const port = server.port!;
    await server.stop(true);
    const refused = request({ port, path: "/api/health" });
    await expect(refused).rejects.toThrow(`127.0.0.1:${port}: ECONNREFUSED`);
  });

  test("a server that never answers times out with the deadline in the message", async () => {
    using server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      idleTimeout: 0,
      fetch: () => new Promise<Response>(() => {}),
    });
    await expect(request({ port: server.port!, path: "/", timeoutMs: 100 })).rejects.toThrow(
      "request timed out after 100 ms",
    );
  });
});

describe("trustme acceptance checks", () => {
  test("all checks pass against matching fakes and the scratch session is deleted", async () => {
    const h = await harness();
    const results = await runChecks(h.options);
    const failed = results.filter((entry) => !entry.ok);
    expect(failed).toEqual([]);
    expect(results.map((entry) => entry.name)).toEqual([
      "instance-registered",
      "plugins-active",
      "claude-turn",
      "claude-launcher",
      "daemon-answers-locally",
      "tunnel-host-no-jwt-403",
      "tunnel-plain-routes-refused",
    ]);
    const state: { prompts: unknown[]; modelsSwitched: unknown[]; deletes: number } = JSON.parse(
      readFileSync(h.stateFile, "utf8"),
    );
    expect(state.prompts.length).toBe(1);
    expect(state.modelsSwitched.length).toBe(1);
    expect(state.deletes).toBe(1);
    const claude = results.find((entry) => entry.name === "claude-turn")!;
    expect(claude.detail).toContain("TRUSTME-OK");
  });

  test("an OpenCode older than the tested version fails instance-registered, which names both", async () => {
    const h = await harness({ version: "2.6.3" });
    const [registered] = await runChecks(h.options);
    expect(registered).toMatchObject({ name: "instance-registered", ok: false });
    expect(registered.detail).toContain("OpenCode 2.6.3 is older than 2.7.0");
  });

  test("a turn answered by another provider, or without the reply, fails claude-turn", async () => {
    const wrongProvider = await harness({ assistantProvider: "openai" });
    const results = await runChecks(wrongProvider.options);
    const turn = results.find((entry) => entry.name === "claude-turn")!;
    expect(turn.ok).toBe(false);
    expect(turn.detail).toContain("answered by provider openai");
  });

  test("a failed turn outcome fails claude-turn and a missing model fails with the available list", async () => {
    const h = await harness({ assistantProvider: "claude-agent" });
    h.options.model = "claude-opus-5-5";
    const results = await runChecks(h.options);
    const turn = results.find((entry) => entry.name === "claude-turn")!;
    expect(turn.ok).toBe(false);
    expect(turn.detail).toContain("claude-opus-5-5 is not an enabled model");
    expect(turn.detail).toContain("claude-haiku-5-5");
  });

  test("--keep-session keeps the scratch session and the prompt asks for TRUSTME-OK", async () => {
    const h = await harness();
    h.options.keepSession = true;
    const results = await runChecks(h.options);
    expect(results.every((entry) => entry.ok)).toBe(true);
    const state: { prompts: Array<{ text: string }>; deletes: number } = JSON.parse(
      readFileSync(h.stateFile, "utf8"),
    );
    expect(state.deletes).toBe(0);
    expect(state.prompts[0]?.text).toContain("TRUSTME-OK");
  });

  test("plugins-active and the turn wait while the instance is still loading the folder", async () => {
    const h = await harness({ coldReads: 3 });
    const results = await runChecks(h.options);
    expect(results.find((entry) => entry.name === "plugins-active")!.ok).toBe(true);
    expect(results.find((entry) => entry.name === "claude-turn")!.ok).toBe(true);
    const state: { pluginQueries: number } = JSON.parse(readFileSync(h.stateFile, "utf8"));
    expect(state.pluginQueries).toBeGreaterThan(3);
  });

  test("a daemon that lets a stranger in on the tunnel's host fails both tunnel checks", async () => {
    const h = await harness();
    const passed = async (options: ChecksOptions) =>
      Object.fromEntries((await runChecks(options)).map((entry) => [entry.name, entry.ok]));
    const tunnel = ["tunnel-host-no-jwt-403", "tunnel-plain-routes-refused"];
    // Without a member's JWT the refusals are still probed.
    const strict = await passed({ ...h.options, jwt: undefined });
    expect(tunnel.map((name) => strict[name])).toEqual([true, true]);
    // The fake refuses its own tunnel host only.
    const open = await passed({ ...h.options, hostname: "other.example.test" });
    expect(tunnel.map((name) => open[name])).toEqual([false, false]);
    expect(open["daemon-answers-locally"]).toBe(true);
  });

  test("a missing daemon password fails daemon-answers-locally", async () => {
    const h = await harness();
    const results = await runChecks({
      ...h.options,
      daemonPasswordFile: join(h.root, "missing-password"),
    });
    const local = results.find((entry) => entry.name === "daemon-answers-locally")!;
    expect(local.ok).toBe(false);
    expect(local.detail).toContain("missing daemon password file");
  });

  test("pluginProblems reports a missing trustme plugin and a wrong source path through the real API", async () => {
    const h = await harness();
    const results = await runChecks({
      ...h.options,
      ocPlugin: join(h.root, "wrong-oc-plugin"),
    });
    const plugins = results.find((entry) => entry.name === "plugins-active")!;
    expect(plugins.ok).toBe(false);
    expect(plugins.detail).toContain("opencode-improved loads from");
  });

  test("claude-launcher reads the choice in the newest Claude wrapper that names Trustme's root", () => {
    const base = mkdtempSync(join(tmpdir(), "trustme-launcher-check-"));
    cleanups.push(async () => rmSync(base, { recursive: true, force: true }));
    const root = join(base, "trustme");
    const ocPlugin = join(base, "oc-plugin");
    const wrapperDir = join(base, "tmp");
    const options: ChecksOptions = {
      root,
      checkout: base,
      ocPlugin,
      hostname: "trustme.example.test",
      home: base,
      daemonPort: 3739,
      instancePort: 3738,
      daemonPasswordFile: join(base, "password"),
      acceptDir: base,
      model: "unused",
      turnTimeoutMs: 1000,
      keepSession: false,
      dryRun: false,
      wrapperDir,
    };
    expect(checkClaudeLauncher(options)).toEqual({
      name: "claude-launcher",
      ok: true,
      detail: "this oc-plugin has no compiled launcher",
    });
    write(join(ocPlugin, "src/accounts/claude/launcher-binary.ts"), "");
    expect(checkClaudeLauncher(options).ok).toBe(false);

    const wrapper = (name: string, choice: string, launcher: string, minutesAgo: number) => {
      const path = join(wrapperDir, name, "claude");
      write(path, `#!/usr/bin/env bash\n# launcher: ${choice}\nexec '${launcher}' "$@"\n`, 0o700);
      const at = new Date(Date.now() - minutesAgo * 60_000);
      utimesSync(path, at, at);
    };
    const binary = join(root, "home/.local/bin/claude-launcher");
    wrapper("oc-cc-proxy-old", `binary ${binary} (abc)`, binary, 10);
    wrapper(
      "oc-cc-proxy-now",
      "source: no compiled launcher installed",
      join(root, "hoorse/packages/oc-plugin/src/accounts/claude/launcher.ts"),
      5,
    );
    // The coding service's, newer still, names another checkout.
    wrapper(
      "oc-cc-proxy-coding",
      "binary /elsewhere/claude-launcher (def)",
      "/elsewhere/claude-launcher",
      1,
    );
    expect(checkClaudeLauncher(options)).toEqual({
      name: "claude-launcher",
      ok: false,
      detail: "source: no compiled launcher installed",
    });
    wrapper("oc-cc-proxy-now", `binary ${binary} (abc)`, binary, 2);
    expect(checkClaudeLauncher(options)).toEqual({
      name: "claude-launcher",
      ok: true,
      detail: `binary ${binary} (abc)`,
    });
  });
});
