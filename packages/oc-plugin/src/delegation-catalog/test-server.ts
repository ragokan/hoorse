import {
  openCodeEnvironment,
  startOpenCode as startIsolatedOpenCode,
  type OpenCodeConfig,
} from "../../test-utils/opencode";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { ciCommand } from "../../test-utils/ci-registry";
import { awaitLocationPlugins } from "../runtime/activation";

interface TestOptions {
  binary?: string;
  config?: OpenCodeConfig | ((root: string) => OpenCodeConfig);
  managed?: boolean;
}

export async function startOpenCode(options: TestOptions = {}) {
  const plugin = path.resolve(import.meta.dir, "../..");
  const settings = typeof options.config === "function" ? undefined : options.config;
  const service = await startIsolatedOpenCode({
    managed: options.managed,
    binary: options.binary,
    config: { plugins: [plugin], ...settings },
  });
  // H's health probe is global; no location has read this root-dependent fixture config yet.
  if (typeof options.config === "function") {
    const configured = options.config(service.root);
    await Bun.write(
      path.join(service.root, "config/opencode/opencode.json"),
      JSON.stringify({
        plugins: [plugin],
        ...configured,
        update: "disable",
      }),
    );
  }
  const env: NodeJS.ProcessEnv = {
    ...openCodeEnvironment(service.root),
    OPENCODE_PASSWORD: service.password,
    HOORSE_HOME: path.join(service.root, "hoorse"),
    TERM: "xterm-256color",
  };
  const clients = new Set<ReturnType<typeof startCli>>();
  function startCli(args: string[], terminal = false) {
    const binary = service.binary;
    const command = terminal ? "python3" : binary;
    const argv = terminal ? [path.join(import.meta.dir, "fixtures/tui.py"), binary, ...args] : args;
    // A group of its own. In CI it registers itself before it runs (test-utils/ci-registry.ts), and
    // the gate stops it by that when a run is cut short.
    const [file, ...clientArgs] = ciCommand([command, ...argv, "--server", service.url]);
    const client = spawn(file, clientArgs, {
      cwd: service.directory,
      env,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    client.stdout.on("data", (chunk) => {
      output += chunk;
    });
    client.stderr.on("data", (chunk) => {
      output += chunk;
    });
    const completed = once(client, "close");
    const handle = {
      completed,
      output: () => output,
      async stop() {
        if (client.exitCode === null && client.signalCode === null && client.pid) {
          process.kill(-client.pid, "SIGTERM");
          await completed;
        }
        clients.delete(handle);
      },
    };
    clients.add(handle);
    return handle;
  }
  async function stop() {
    for (const client of clients) await client.stop();
    await service.stop();
  }
  const authorization = `Basic ${btoa(`opencode:${service.password}`)}`;
  async function request(route: string, init: RequestInit = {}, folder = service.directory) {
    // A caller waits for a cold Location's plugins, as the daemon does (src/runtime/activation.ts).
    if (init.method === "POST" && route.startsWith("/api/rpc/"))
      await awaitLocationPlugins({
        base: new URL(`${service.url}/`),
        headers: { authorization },
        directory: folder,
        pluginID: decodeURIComponent(route.split("/")[3]),
      });
    const endpoint = new URL(route, service.url);
    endpoint.searchParams.set("location[directory]", folder);
    const headers = new Headers(init.headers);
    if (!headers.has("authorization")) headers.set("authorization", authorization);
    if (!headers.has("content-type")) headers.set("content-type", "application/json");
    const response = await fetch(endpoint, { ...init, headers });
    if (!response.ok)
      throw new Error(`OpenCode ${route}: ${response.status} ${await response.text()}`);
    if (response.status === 204) return null;
    return response.json();
  }
  /** Call a plugin RPC method from `folder`'s Location; an RPC error throws. */
  async function rpc(method: string, input: unknown = {}, folder = service.directory) {
    const result = await request(
      `/api/rpc/opencode-improved/${method}`,
      { method: "POST", body: JSON.stringify({ input }) },
      folder,
    );
    if (result.error) throw new Error(JSON.stringify(result.error));
    return result.output;
  }
  async function events(signal: AbortSignal) {
    const response = await fetch(`${service.url}/api/event?types=location.shutdown`, {
      headers: { Authorization: authorization },
      signal,
    });
    if (!response.ok || !response.body)
      throw new Error(`OpenCode event stream: ${response.status}`);
    return response.body;
  }
  async function diagnostics() {
    const directory = path.join(service.root, "data/opencode/log");
    const files = await readdir(directory);
    const contents = await Promise.all(
      files.map((file) => Bun.file(path.join(directory, file)).text()),
    );
    return contents.join("\n");
  }
  return { ...service, request, rpc, events, startCli, stop, diagnostics };
}
