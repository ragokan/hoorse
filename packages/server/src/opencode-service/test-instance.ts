import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { createWriteStream } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { installTestOpenCode, testOpenCodeVersion } from "../../../../test-utils/opencode-binary";
import { ccProxyStandIn, openCodeEnvironment } from "../../../../test-utils/opencode";
import { waitFor } from "../../../../test-utils/bun";
import { getAvailablePort } from "../../../../test-utils/ports";
import { spawnTestProcess, type TestProcess } from "../../../../test-utils/opencode-process";
import { discover, headers, ProbeError, type Registration } from "./discovery";

export interface IsolatedOptions {
  config?: Record<string, unknown>;
}

interface WaitOptions {
  timeoutMS?: number;
  intervalMS?: number;
}

async function until<T>(
  read: () => Promise<T>,
  accept: (value: T) => boolean,
  options: WaitOptions = {},
): Promise<T> {
  let value!: T;
  await waitFor(
    async () => {
      value = await read();
      if (!accept(value)) throw new Error("OpenCode condition timed out");
    },
    { timeout: options.timeoutMS ?? 15000, interval: options.intervalMS ?? 100 },
  );
  return value;
}

export async function createIsolatedService(options: IsolatedOptions = {}) {
  const binary =
    process.env.HOORSE_TEST_OPENCODE_BIN ??
    (await installTestOpenCode({ version: testOpenCodeVersion() })).binary;
  const root = await mkdtemp(path.join(tmpdir(), "hoorse-s6-"));
  const port = await getAvailablePort();
  const password = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
  const environment: NodeJS.ProcessEnv = {
    ...openCodeEnvironment(root),
    PATH: `${ccProxyStandIn(root)}:${path.dirname(process.execPath)}:/usr/local/bin:/usr/bin:/bin`,
    HOORSE_HOME: path.join(root, "hoorse"),
    HOORSE_LISTEN: `127.0.0.1:${await getAvailablePort()}`,
    HOORSE_TEST_OPENCODE_BIN: binary,
  };
  const configDir = path.join(root, "config/opencode");
  const registrationFile = path.join(root, "state/opencode/service.json");
  await Promise.all(
    ["config/opencode", "data", "state", "cache", "tmp", "folder", "hoorse"].map((dir) =>
      mkdir(path.join(root, dir), { recursive: true }),
    ),
  );
  await writeFile(
    path.join(configDir, "service.json"),
    JSON.stringify({ hostname: "127.0.0.1", port, password, cors: ["https://hoorse.test"] }),
    { mode: 0o600 },
  );
  await writeFile(
    path.join(configDir, "opencode.json"),
    JSON.stringify({ update: "disable", ...options.config }),
    { mode: 0o600 },
  );
  const processes: TestProcess[] = [];
  const auxiliaries: TestProcess[] = [];
  let endpoint: Registration | null = null;

  async function start() {
    const log = createWriteStream(path.join(root, `service-${processes.length}.log`), {
      mode: 0o600,
    });
    // OpenCode's shared service, isolated: it reads its launch settings and registers itself.
    const child = await spawnTestProcess(
      { binary, args: ["serve", "--service"], stdio: false },
      { env: environment, cwd: root },
    );
    processes.push(child);
    if (child.stdout === null || child.stderr === null)
      throw new Error("Expected child output pipes");
    child.stdout.pipe(log, { end: false });
    child.stderr.pipe(log, { end: false });
    child.owner.once("close", () => log.end());
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline) {
      if (child.owner.exitCode !== null)
        throw new Error(
          `OpenCode exited ${child.owner.exitCode}: ${await readFile(path.join(root, `service-${processes.length - 1}.log`), "utf8")}`,
        );
      try {
        endpoint = await discover(registrationFile);
        return endpoint;
      } catch (error) {
        const transient =
          error instanceof TypeError ||
          error instanceof DOMException ||
          (error instanceof ProbeError && error.status === 503) ||
          (error instanceof Error &&
            "code" in error &&
            (error.code === "ENOENT" || error.code === "ESRCH"));
        if (!transient) throw error;
        await Bun.sleep(100);
      }
    }
    throw new Error("OpenCode startup timed out");
  }

  async function stop() {
    for (const child of processes) {
      await child.stop();
    }
    endpoint = null;
  }

  async function request(route: string, init: RequestInit = {}) {
    if (endpoint === null) throw new Error("OpenCode has not started");
    return requestTo({ endpoint, route, init });
  }

  async function cli(args: string[]) {
    const child = await spawnTestProcess(
      { binary, args, stdio: false },
      { env: environment, cwd: root },
    );
    auxiliaries.push(child);
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    const code = await new Promise<number | null>((resolve, reject) => {
      child.owner.once("error", reject);
      child.owner.once("close", resolve);
    });
    return { code, stdout, stderr };
  }

  async function startReplacement() {
    const child = await spawnTestProcess(
      {
        binary,
        args: ["serve", "--service", "--hostname", "127.0.0.1", "--port", "0"],
        stdio: false,
      },
      { env: environment, cwd: root },
    );
    auxiliaries.push(child);
    child.stdout.resume();
    child.stderr.resume();
    return until(
      async () => {
        if (child.owner.exitCode !== null || child.owner.signalCode !== null)
          throw new Error("Isolated replacement exited before discovery");
        return discover(registrationFile).catch(() => null);
      },
      (registration) => registration !== null && registration.pid === child.pid,
    ).then((registration) => {
      if (!registration) throw new Error("Missing isolated replacement registration");
      return registration;
    });
  }

  async function close() {
    await Promise.all([...processes, ...auxiliaries].map((child) => child.stop()));
    endpoint = null;
    await rm(root, { recursive: true, force: true });
  }
  return {
    root,
    port,
    environment,
    registrationFile,
    start,
    startReplacement,
    stop,
    request,
    cli,
    close,
  };
}

interface EndpointRequest {
  endpoint: Registration;
  route: string;
  init: RequestInit;
}

async function requestTo({ endpoint, route, init }: EndpointRequest) {
  const requestHeaders = headers(endpoint);
  requestHeaders.set("Content-Type", "application/json");
  new Headers(init.headers).forEach((value, key) => requestHeaders.set(key, value));
  return fetch(new URL(route, endpoint.url), {
    ...init,
    headers: requestHeaders,
    signal: AbortSignal.timeout(15000),
  });
}
