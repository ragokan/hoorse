import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { faultCause } from "../connection.js";
import {
  openCodeClient,
  openCodeEnvironment,
  startOpenCode,
  type OpenCodeConfig,
} from "../../../../../test-utils/opencode.js";
import { installTestOpenCode } from "../../../../../test-utils/opencode-binary.js";
import { startFakeModel } from "../../../../../test-utils/opencode-model.js";
import {
  signalGroup,
  spawnTestProcess,
  type TestProcess,
} from "../../../../../test-utils/opencode-process.js";
import { closing } from "../../../../../test-utils/closing.js";
import { isProcessRunning } from "../../../../../test-utils/process-liveness";

// The harness's version seam: the harness installs that release and checks the binary against
// `HOORSE_TEST_OPENCODE_VERSION`. CI pins the tested binary in `HOORSE_TEST_OPENCODE_BIN`, so
// another version passes its own binary. Tests in a file run one at a time, so the variable
// is set only around the start.
async function withHarnessVersion<T>(
  version: string | undefined,
  run: (binary: string | undefined) => Promise<T>,
) {
  if (version === undefined) return run(undefined);
  const { binary } = await installTestOpenCode({ version });
  const previous = process.env.HOORSE_TEST_OPENCODE_VERSION;
  process.env.HOORSE_TEST_OPENCODE_VERSION = version;
  try {
    return await run(binary);
  } finally {
    if (previous === undefined) delete process.env.HOORSE_TEST_OPENCODE_VERSION;
    else process.env.HOORSE_TEST_OPENCODE_VERSION = previous;
  }
}

export async function isolatedOpenCode(
  // A plugin is a path or a `{ package, options }` entry for one that takes options.
  options: {
    plugins?: OpenCodeConfig["plugins"];
    version?: string;
    /** Load a folder's own `opencode.json` and `.opencode`, as an installed service does; the harness turns it off. */
    projectConfig?: true;
  } = {},
) {
  // Every prompt any case sends gets the same reply, so no file counts the prompts of the others.
  const model = startFakeModel({
    turns: [{ text: "fixture model reply", reasoning: ["fixture ", "reasoning"] }],
    repeatLast: true,
  });
  const service = await withHarnessVersion(options.version, (binary) =>
    startOpenCode({
      binary,
      ...(options.projectConfig
        ? { plain: { env: { OPENCODE_DISABLE_PROJECT_CONFIG: undefined } } }
        : {}),
      config: {
        ...model.config,
        plugins: options.plugins,
        // Match normal global policy; unrelated startup problems would contaminate fixtures.
        agents: { general: { disabled: true }, explore: { disabled: true } },
        experimental: { media_blob: true },
      },
    }),
  ).catch(async (error) => {
    await model.stop();
    throw error;
  });
  // The harness's tested binary; restarts and `opencode run` use the same one.
  const { root, directory, password, binary } = service;
  const env: NodeJS.ProcessEnv = {
    ...openCodeEnvironment(root),
    OPENCODE_PASSWORD: password,
  };
  const headers = {
    authorization: `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`,
  };
  // The isolated root's own registration: the daemon discovers OpenCode through it, and
  // opencode-improved finds its own service through it. Never the machine's service.json.
  const serviceFile = join(root, "state/opencode/service.json");
  let url = service.url;
  let pid = service.pid;
  let version = "";
  let replacement: TestProcess | undefined;
  const clients = new Set<TestProcess>();
  async function register() {
    // The binary's own answer, so a harness version below or above the tested one registers as itself.
    const info: { version: string } = await fetch(new URL("/api/info", url), { headers }).then(
      (response) => response.json(),
    );
    version = info.version;
    await mkdir(join(root, "state/opencode"), { recursive: true });
    await writeFile(serviceFile, JSON.stringify({ id: "isolated", url, password, version, pid }), {
      mode: 0o600,
    });
  }
  try {
    await register();
  } catch (error) {
    await service.stop();
    await model.stop();
    throw error;
  }
  return closing({
    root,
    directory,
    password,
    serviceFile,
    env,
    binary,
    headers,
    get url() {
      return url;
    },
    get version() {
      return version;
    },
    // A client for the current server; a restart replaces the URL.
    get client() {
      return openCodeClient(url, headers);
    },
    // H currently removes its DB on stop. Keep the exact isolated root for this
    // restart test, then let H clean it after the replacement has also stopped.
    async restart() {
      if (replacement) await replacement.stop();
      else await stopGroup(pid);
      replacement = await spawnTestProcess(
        { binary, args: ["serve", "--hostname", "127.0.0.1", "--port", "0"], stdio: false },
        { cwd: directory, env },
      );
      pid = replacement.pid;
      url = await new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Isolated restart timed out")), 20_000);
        let output = "";
        replacement!.stdout.on("data", (chunk: Buffer) => {
          output += chunk.toString();
          const match = /server listening on (http:\/\/127\.0\.0\.1:(\d+))/.exec(output);
          if (!match) return;
          clearTimeout(timer);
          if (match[2] === "49374") reject(new Error("Isolated restart selected forbidden port"));
          else resolve(match[1]);
        });
        replacement!.stderr.resume();
        replacement!.owner.once("error", (error) => {
          clearTimeout(timer);
          reject(error);
        });
        replacement!.owner.once("exit", (code) => {
          clearTimeout(timer);
          reject(new Error(`Isolated restart exited ${code}`));
        });
      });
      await register();
    },
    /**
     * What the service answers right now, for a failed call's report: an authenticated health
     * probe, whether the registration still names this process, and whether the process lives.
     * Fixed categories only, never a body, URL or password.
     */
    async diagnose() {
      let health: string;
      let info: unknown;
      try {
        const response = await fetch(new URL("/api/info", url), {
          headers,
          signal: AbortSignal.timeout(2_000),
        });
        health = response.ok ? "ok" : `http_${response.status}`;
        info = response.ok ? await response.json() : await response.body?.cancel();
      } catch (error) {
        health = faultCause("call", error).kind;
      }
      let registration: string;
      try {
        const saved: unknown = JSON.parse(await readFile(serviceFile, "utf8"));
        const field = (value: unknown, key: string) =>
          typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined;
        if (field(saved, "url") !== url || field(saved, "pid") !== pid) registration = "stale";
        else if (
          info !== undefined &&
          (field(info, "pid") !== pid || field(info, "version") !== field(saved, "version"))
        )
          registration = "identity_mismatch";
        else registration = "matches";
      } catch (error) {
        registration = faultCause("discovery", error).kind;
      }
      return { health, registration, processAlive: isProcessRunning(pid) };
    },
    async close() {
      await Promise.all(
        [...clients, ...(replacement ? [replacement] : [])].map((child) => child.stop()),
      );
      await service.stop();
      await model.stop();
    },
    async run(args: string[]): Promise<{ code: number | null; output: string }> {
      const client = await spawnTestProcess(
        { binary, args, stdio: false },
        { cwd: directory, env: { ...env, PWD: directory } },
      );
      clients.add(client);
      return await new Promise((resolve, reject) => {
        let output = "";
        let timedOut = false;
        const timer = setTimeout(() => {
          timedOut = true;
          void client
            .stop()
            .then(() => reject(new Error("Isolated OpenCode CLI timed out")), reject);
        }, 20_000);
        client.stdout.on("data", (chunk: Buffer) => {
          output += chunk.toString();
        });
        client.stderr.on("data", (chunk: Buffer) => {
          output += chunk.toString();
        });
        client.owner.once("error", (error) => {
          clearTimeout(timer);
          clients.delete(client);
          reject(error);
        });
        client.owner.once("close", (code) => {
          clearTimeout(timer);
          clients.delete(client);
          if (timedOut) return;
          resolve({ code, output });
        });
      });
    },
  });
}
async function stopGroup(pid: number) {
  signalGroup(pid, "SIGTERM");
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline) {
    if (!isProcessRunning(pid)) return;
    await Bun.sleep(20);
  }
  signalGroup(pid, "SIGKILL");
}
