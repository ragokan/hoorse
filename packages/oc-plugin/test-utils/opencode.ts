import { OpenCode, type ConfigEntry, type OpenCodeClient } from "@opencode/client";
import { awaitLocationPlugins } from "../src/runtime/activation.js";
import { signalGroup, spawnTestProcess, type TestProcess } from "./opencode-process";
export { signalGroup } from "./opencode-process";
import type { ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { lstat, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { installTestOpenCode, testOpenCodeVersion } from "./opencode-binary.js";

export type OpenCodeConfig = Extract<ConfigEntry, { type: "document" }>["info"];

export interface OpenCodeOptions {
  config?: OpenCodeConfig;
  plugins?: OpenCodeConfig["plugins"];
  binary?: string;
  managed?: boolean;
  /** Fixed server password, for tests that need two services to accept the same credential. */
  password?: string;
  /**
   * Plain `opencode serve` on a fixed port: no `--service`, no `--stdio`, `OPENCODE_PASSWORD` in
   * the environment, and a registration the harness writes once it answers, as the shared service
   * would, so the plugin finds its own server. `args` adds flags that retain plain mode; `env`
   * adds or replaces variables, and `undefined` removes one.
   */
  plain?: { args?: readonly string[]; env?: Record<string, string | undefined> };
  managedConfigPaths?: readonly string[];
  managedConfigKnownEmpty?: true;
  probeTimeoutMs?: number;
  createClient?: (url: string, headers: Record<string, string>) => OpenCodeClient;
  installBinary?: typeof installTestOpenCode;
}

interface VersionProbeOptions {
  binary: string;
  directory: string;
  env: NodeJS.ProcessEnv;
  expectedVersion: string;
  timeoutMs: number;
}

// A binary that answered the probe keeps its answer for this process, until the file changes: the
// probe is a process start of its own, about 35 ms, and every boot paid it.
const probed = new Set<string>();

async function checkVersion(options: VersionProbeOptions): Promise<void> {
  const file = await stat(options.binary).catch(() => undefined);
  const key = file
    ? `${options.binary}\0${options.expectedVersion}\0${file.mtimeMs}\0${file.size}`
    : undefined;
  if (key && probed.has(key)) return;
  await probeVersion(options);
  if (key) probed.add(key);
}

async function probeVersion(options: VersionProbeOptions): Promise<void> {
  const probe = await spawnTestProcess(
    { binary: options.binary, args: ["--version"], stdio: false },
    { env: options.env, cwd: options.directory },
  );
  let stdout = "";
  let stderr = "";
  probe.stdout.on("data", (data: Buffer) => {
    stdout = (stdout + data.toString()).slice(-16_384);
  });
  probe.stderr.on("data", (data: Buffer) => {
    stderr = (stderr + data.toString()).slice(-16_384);
  });
  let timedOut = false;
  const timer = globalThis.setTimeout(() => {
    timedOut = true;
    if (probe.pid) signalGroup(probe.pid, "SIGKILL");
  }, options.timeoutMs);
  try {
    const code = await new Promise<number | null>((resolve, reject) => {
      probe.owner.once("error", reject);
      probe.owner.once("close", resolve);
    });
    if (timedOut) throw new Error(`OpenCode version probe timed out after ${options.timeoutMs} ms`);
    if (code !== 0 || stdout.trim() !== `opencode v${options.expectedVersion}`) {
      throw new Error(
        `Expected OpenCode ${options.expectedVersion}; binary reported ${JSON.stringify(stdout.trim())} (exit ${code}): ${stderr}`,
      );
    }
  } finally {
    globalThis.clearTimeout(timer);
    await probe.stop();
  }
}

async function refuseManagedConfig(options: OpenCodeOptions): Promise<void> {
  if (options.managedConfigKnownEmpty === true) return;
  const paths = [
    "/Library/Application Support/opencode",
    `/Library/Managed Preferences/${userInfo().username}/ai.opencode.managed.plist`,
    "/Library/Managed Preferences/ai.opencode.managed.plist",
  ];
  for (const path of [...paths, ...(options.managedConfigPaths ?? [])]) {
    try {
      await lstat(path);
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") continue;
      throw error;
    }
    throw new Error(
      `Managed OpenCode config exists: ${path}. Refusing an unisolated test; managedConfigKnownEmpty requires an explicit assertion that all managed sources are empty.`,
    );
  }
}

export interface OpenCodeService extends AsyncDisposable {
  binary: string;
  url: string;
  password: string;
  client: OpenCodeClient;
  root: string;
  directory: string;
  database: string;
  pid: number;
  stop(): Promise<void>;
}

const registrationOf = (service: Pick<OpenCodeService, "root">) =>
  join(service.root, "state/opencode/service.json");

/**
 * Whether OpenCode itself registered `service` (`serve --service`, which writes an `id`). It stops
 * such a service about 5 s after another writer changes the file, even by a version number, so
 * nothing but OpenCode may write that file.
 */
export async function ownsRegistration(service: Pick<OpenCodeService, "root">): Promise<boolean> {
  try {
    return typeof JSON.parse(await readFile(registrationOf(service), "utf8")).id === "string";
  } catch {
    return false;
  }
}

/**
 * Publish `service` in its root's `state/opencode/service.json`, where the plugin's own-service
 * discovery looks; `serve --stdio` owns no registration. `fields` replaces or adds registration
 * fields, such as a proxy `url` or a `version`. A managed service has its own registration, which
 * this refuses to change (see `ownsRegistration`): fault it inside the process instead.
 */
export async function registerService(
  service: Pick<OpenCodeService, "root" | "url" | "pid" | "password">,
  fields: Record<string, unknown> = {},
) {
  if (await ownsRegistration(service))
    throw new Error(
      "OpenCode registered this service itself and stops it when another writer changes the registration",
    );
  await mkdir(join(service.root, "state/opencode"), { recursive: true });
  await writeFile(
    registrationOf(service),
    JSON.stringify({ url: service.url, pid: service.pid, password: service.password, ...fields }),
    { mode: 0o600 },
  );
}

/**
 * opencode-improved launches Claude through `cc-proxy` from PATH unless a fixture sets
 * `ccProxyPath` (the release config uses an absolute path). Either lookup could reach real accounts,
 * so each test root gets both failing aliases, recording arguments in `cc-proxy.log`. Keep the
 * returned directory first on any PATH a fixture builds itself.
 */
export function ccProxyStandIn(root: string): string {
  const bin = join(root, "test-bin");
  mkdirSync(bin, { recursive: true });
  for (const command of ["cc-proxy", "oci"])
    writeFileSync(
      join(bin, command),
      '#!/bin/sh\nprintf \'%s\\n\' "$*" >> "$(dirname "$0")/cc-proxy.log"\necho "cc-proxy is unavailable in tests; set ccProxyPath to a fixture" >&2\nexit 1\n',
      { mode: 0o700 },
    );
  return bin;
}

// Restarts and attachments must not regain the runner's credentials or shell startup files.
export function openCodeEnvironment(root: string): NodeJS.ProcessEnv {
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => /^(PATH|LANG|LC_.*|TERM)$/.test(key)),
  );
  return {
    ...inherited,
    PATH: [ccProxyStandIn(root), inherited.PATH].filter(Boolean).join(":"),
    NODE_ENV: "test",
    HOME: root,
    TMPDIR: join(root, "tmp"),
    // A test OpenCode lives for seconds, too short to repay what its JavaScript engine spends to run code
    // faster later: compiling it early, a third compiler tier (FTL) and marking the heap on several threads.
    // Without those a boot and the work after it take about a third less CPU in the same wall time. Its
    // children (the fake CLIs) inherit all of it.
    BUN_JSC_useFTLJIT: "0",
    BUN_JSC_numberOfGCMarkers: "1",
    BUN_JSC_thresholdForJITSoon: "1000",
    BUN_JSC_thresholdForJITAfterWarmUp: "5000",
    BUN_JSC_thresholdForOptimizeSoon: "20000",
    BUN_JSC_thresholdForOptimizeAfterWarmUp: "20000",
    OPENCODE_TEST_HOME: root,
    XDG_CONFIG_HOME: join(root, "config"),
    XDG_DATA_HOME: join(root, "data"),
    XDG_STATE_HOME: join(root, "state"),
    XDG_CACHE_HOME: join(root, "cache"),
    OPENCODE_CONFIG_DIR: join(root, "config/opencode"),
    OPENCODE_DB: join(root, "opencode.db"),
    OPENCODE_DISABLE_AUTOUPDATE: "1",
    OPENCODE_DISABLE_MODELS_FETCH: "1",
    OPENCODE_DISABLE_PROJECT_CONFIG: "1",
    OPENCODE_DISABLE_CLAUDE_CODE: "1",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_TERMINAL_PROMPT: "0",
  };
}

// Plain serve needs its URL before plugin load. A released reservation can be stolen; startup
// retries only that native bind failure, with a fresh private root and port.
function freePort(): number {
  for (;;) {
    const server = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
    const { port } = server;
    server.stop(true);
    if (port !== 49374 && port !== 49494) return port;
  }
}

// --stdio is the default and ends with its pipe; --service and plain serve end by signal.
async function launchShape(options: OpenCodeOptions, env: NodeJS.ProcessEnv) {
  if (!options.plain)
    return {
      mode: [options.managed ? "--service" : "--stdio"],
      port: 0,
      signalled: options.managed === true,
    };
  const port = freePort();
  for (const [name, value] of Object.entries(options.plain.env ?? {}))
    if (value === undefined) delete env[name];
    else env[name] = value;
  return { mode: options.plain.args ?? [], port, signalled: true };
}

async function testBinary(options: OpenCodeOptions, version: string): Promise<string> {
  return (
    options.binary ??
    process.env.HOORSE_TEST_OPENCODE_BIN ??
    (await (options.installBinary ?? installTestOpenCode)({ version })).binary
  );
}

class PlainBindConflict extends Error {}

function startupFailure(plain: boolean, port: number, code: number, output: string) {
  const message = `OpenCode exited ${code}: ${output}`;
  return plain &&
    output.includes("ServeError") &&
    output.includes(`Failed to start server. Is port ${port} in use?`)
    ? new PlainBindConflict(message)
    : new Error(message);
}

/**
 * A managed service that exits before stop() leaves nothing in a test's output but a reset connection
 * (ECONNRESET, ECONNREFUSED, 503 service_stopping). OpenCode's own log says why (for one, "managed service
 * registration replaced; shutting down"), and goes with the root at stop(), so print its tail as the exit arrives.
 */
function reportEarlyExit(
  guardian: ChildProcess,
  managed: boolean | undefined,
  stopped: () => boolean,
  service: { root: string; pid: number; password: string },
) {
  if (!managed) return;
  guardian.once("exit", () => {
    if (stopped()) return;
    let log = "(no log)";
    try {
      log = readFileSync(join(service.root, "data/opencode/log/opencode.log"), "utf8");
    } catch {}
    const tail = log
      .trimEnd()
      .split("\n")
      .slice(-8)
      .map((line) => line.slice(0, 400))
      .join("\n");
    console.error(
      `OpenCode service ${service.pid} exited before stop(); the tail of its own log (data/opencode/log/opencode.log):\n${tail.replaceAll(service.password, "<password>")}`,
    );
  });
}

export async function startOpenCode(options: OpenCodeOptions = {}): Promise<OpenCodeService> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await startOpenCodeAttempt(options);
    } catch (error) {
      if (!(error instanceof PlainBindConflict) || attempt >= 2) throw error;
    }
  }
}

async function startOpenCodeAttempt(options: OpenCodeOptions): Promise<OpenCodeService> {
  if (options.plain && options.managed) throw new Error("plain and managed are exclusive");
  await refuseManagedConfig(options);
  const expectedVersion = testOpenCodeVersion();
  const binary = await testBinary(options, expectedVersion);
  const root = await mkdtemp(join(tmpdir(), "hoorse-opencode-"));
  const directory = join(root, "project");
  const password = options.password ?? randomBytes(32).toString("base64url");
  const env = openCodeEnvironment(root);
  if (!options.managed) env.OPENCODE_PASSWORD = password;
  const { mode, port, signalled } = await launchShape(options, env);
  let child: TestProcess | undefined;
  try {
    await mkdir(directory, { recursive: true });
    await mkdir(join(root, "tmp"), { recursive: true });
    await mkdir(join(root, "config/opencode"), { recursive: true });
    const config = {
      ...options.config,
      update: "disable",
      plugins: options.plugins ?? options.config?.plugins ?? [],
    };
    await Bun.write(join(root, "config/opencode/opencode.json"), JSON.stringify(config));
    if (options.managed)
      await writeFile(join(root, "config/opencode/service.json"), JSON.stringify({ password }), {
        mode: 0o600,
      });
    await checkVersion({
      binary,
      directory,
      env,
      expectedVersion,
      // About 35 ms when the host is idle; a starved one (load above 30, tests at background priority)
      // took more than 5 s. A probe that hangs is still caught, 30 s on.
      timeoutMs: options.probeTimeoutMs ?? 30_000,
    });
    const owner = await spawnTestProcess(
      {
        binary,
        args: ["serve", ...mode, "--hostname", "127.0.0.1", "--port", String(port)],
        stdio: !signalled,
      },
      { env, cwd: directory },
    );
    child = owner;
    let output = "";
    let spawnError: Error | undefined;
    owner.owner.on("error", (error) => {
      spawnError = error;
    });
    const collect = (chunk: Buffer) => {
      output = (output + chunk.toString()).slice(-16_384);
    };
    owner.stdout.on("data", collect);
    owner.stderr.on("data", collect);
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      if (spawnError) throw spawnError;
      if (owner.owner.exitCode !== null)
        throw startupFailure(options.plain !== undefined, port, owner.owner.exitCode, output);
      const match = output.match(/https?:\/\/127\.0\.0\.1:(\d+)/);
      if (match) {
        const url = `http://127.0.0.1:${match[1]}`;
        if (match[1] === "49374") throw new Error("OpenCode selected forbidden port 49374");
        const headers = {
          Authorization: `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`,
        };
        const client = options.createClient
          ? options.createClient(url, headers)
          : OpenCode.make({ baseUrl: url, headers, fetch: callerFetch(url, headers) });
        await client.server.info({ signal: AbortSignal.timeout(5_000) });
        if (owner.pid === undefined) throw new Error("OpenCode has no process ID");
        if (options.plain) {
          await mkdir(join(env.XDG_STATE_HOME!, "opencode"), { recursive: true });
          await writeFile(
            join(env.XDG_STATE_HOME!, "opencode/service.json"),
            JSON.stringify({ url, pid: owner.pid, password }),
            { mode: 0o600 },
          );
        }
        let stopped: Promise<void> | undefined;
        reportEarlyExit(owner.owner, options.managed, () => stopped !== undefined, {
          root,
          pid: owner.pid,
          password,
        });
        return {
          binary,
          url,
          password,
          client,
          root,
          directory,
          database: env.OPENCODE_DB!,
          pid: owner.pid,
          stop() {
            stopped ??= owner.stop().finally(() => rm(root, { recursive: true, force: true }));
            return stopped;
          },
          // `this`, so a fixture that spreads the service and overrides stop() disposes through its own.
          [Symbol.asyncDispose](this: OpenCodeService) {
            return this.stop();
          },
        };
      }
      await setTimeout(25);
    }
    throw new Error(`OpenCode startup timed out: ${output}`);
  } catch (error) {
    if (child) await child.stop();
    await rm(root, { recursive: true, force: true });
    throw error;
  }
}

// Tests call plugin RPCs as the daemon does: wait for the requested plugin in this Location.
function callerFetch(url: string, headers: Record<string, string>): typeof fetch {
  const base = new URL(`${url}/`);
  return Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const target = new URL(request.url);
      if (request.method === "POST" && target.pathname.startsWith("/api/rpc/"))
        await awaitLocationPlugins({
          base,
          headers,
          directory: target.searchParams.get("location[directory]") ?? undefined,
          pluginID: decodeURIComponent(target.pathname.split("/")[3]),
          signal: request.signal,
        });
      return fetch(request);
    },
    { preconnect: fetch.preconnect },
  );
}
