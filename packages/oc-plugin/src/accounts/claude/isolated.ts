import { mkdtemp, mkdir, writeFile, rm, readFile, readdir, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { startOpenCode, type OpenCodeConfig } from "../../../test-utils/opencode";
import { installTestOpenCode, testOpenCodeVersion } from "../../../test-utils/opencode-binary";
import { shellQuote } from "../../shared/shell-quote";

export interface IsolatedOptions {
  /** Exercise Hoorse's authenticated own-service discovery rather than an unregistered stdio server. */
  plain?: boolean;
  /** cc-proxy's models.json; when present the fake `cc-proxy run` injects it as a modelPicker. */
  models?: {
    list: { model: string; label: string; behavesAs?: string; contextWindow?: number }[];
  };
  config?: OpenCodeConfig;
  /** Hold fake model probes until the test releases the private gate file. */
  holdProbes?: boolean;
  /** Extra variables for every OpenCode start of this service. */
  env?: Record<string, string>;
}

export async function startIsolated(options: IsolatedOptions = {}) {
  const root = await mkdtemp(join(tmpdir(), "s1-cc-proxy-"));
  const bin = join(root, "bin");
  // As deployed, ccProxyPath names cc-proxy while PATH has only a plain `claude`.
  const proxyBin = join(root, "proxy-bin");
  const home = join(root, "pinned-home");
  const helper = join(root, "helper");
  const projects = join(root, "projects");
  for (const directory of [bin, proxyBin, home, helper, projects]) await mkdir(directory);
  for (const directory of [home, helper]) await symlink(projects, join(directory, "projects"));
  for (const [path, entry] of [
    [join(bin, "claude"), "fake-claude.ts"],
    [join(proxyBin, "cc-proxy"), "fixtures/cc-proxy.ts"],
  ])
    await writeFile(
      path,
      `#!/usr/bin/env bash\nexec bun ${shellQuote(join(import.meta.dir, entry))} "$@"\n`,
      { mode: 0o700 },
    );
  // Shadows any installed cc-proxy: a launch that resolves it by name fails and is recorded.
  await writeFile(
    join(bin, "cc-proxy"),
    `#!/usr/bin/env bash\necho "$*" >> "$S1_LOG.fallback"\necho "PATH cc-proxy used" >&2\nexit 1\n`,
    { mode: 0o700 },
  );
  const env: Record<string, string> = {
    S1_LOG: join(root, "claude.jsonl"),
    S1_HOME: home,
    S1_PROXY_STATE: join(root, "proxy-state"),
    S1_FAIL_PROBES: join(root, "fail-probes"),
    S1_RESULT_ERROR: join(root, "result-error"),
    S1_OUTPUT_TOKENS: join(root, "output-tokens"),
  };
  await writeFile(env.S1_PROXY_STATE, "online");
  await writeFile(env.S1_FAIL_PROBES, "0");
  await writeFile(env.S1_RESULT_ERROR, "");
  await writeFile(env.S1_OUTPUT_TOKENS, "");
  if (options.holdProbes) {
    env.S1_PROBE_GATE = join(root, "probe-gate");
    await writeFile(env.S1_PROBE_GATE, "hold");
  }
  Object.assign(env, options.env);
  if (options.models) {
    const models = join(root, "models.json");
    await writeFile(models, JSON.stringify(options.models));
    Object.assign(env, { S1_MODELS: models });
  }
  const subscribers = new Set<ReadableStreamDefaultController<Uint8Array>>();
  const encoder = new TextEncoder();
  let connections = 0;
  let online = true;
  const events = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    fetch(request) {
      if (!online) return new Response(null, { status: 503 });
      if (new URL(request.url).pathname !== "/cc/v1/events")
        return new Response(null, { status: 404 });
      if (request.headers.get("authorization") !== "Bearer fixture-api-token")
        return new Response(null, { status: 401 });
      connections++;
      let subscriber: ReadableStreamDefaultController<Uint8Array>;
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          subscriber = controller;
          subscribers.add(controller);
          controller.enqueue(encoder.encode(": ready\n\n"));
        },
        cancel() {
          subscribers.delete(subscriber);
        },
      });
      return new Response(body, { headers: { "content-type": "text/event-stream" } });
    },
  });
  const plugins = [
    // OpenCode 2.6.0 caps Claude and OpenAI windows that no config entry sets; these tests read the
    // windows the plugin discovers, so the native caps stay off (hosts keep them).
    "-opencode.provider.claude-context-caps",
    "-opencode.provider.openai-context-caps",
    {
      package: join(import.meta.dir, "fixtures/plugin"),
      options: {
        ccProxyPath: join(proxyBin, "cc-proxy"),
        ccProxyUrl: events.url.origin,
        ccProxyHelperHome: helper,
      },
    },
  ];
  const binary =
    process.env.HOORSE_TEST_OPENCODE_BIN ??
    (await installTestOpenCode({ version: testOpenCodeVersion() })).binary;
  const wrapper = join(root, "opencode");
  await writeFile(
    wrapper,
    [
      "#!/usr/bin/env bash",
      ...Object.entries(env).map(([name, value]) => `export ${name}=${shellQuote(value)}`),
      `export PATH=${shellQuote(bin)}:"$PATH"`,
      `export OPENCODE_DB=${shellQuote(join(root, "opencode.db"))}`,
      // Create only fake control credentials inside the harness-provided HOME.
      'mkdir -p "$HOME/.cc-proxy/secrets"',
      'printf %s fixture-api-token > "$HOME/.cc-proxy/secrets/api-token"',
      `exec ${shellQuote(binary)} "$@"`,
      "",
    ].join("\n"),
    { mode: 0o700 },
  );
  let service: Awaited<ReturnType<typeof startOpenCode>>;
  try {
    service = await startOpenCode({
      binary: wrapper,
      plugins,
      config: options.config,
      ...(options.plain ? { plain: {} } : {}),
    });
  } catch (error) {
    await events.stop(true);
    await rm(root, { recursive: true, force: true });
    throw error;
  }
  const configFile = join(service.root, "config/opencode/opencode.json");
  const startConfig = await readFile(configFile, "utf8");
  async function call(path: string, body?: unknown) {
    const response = await fetch(`${service.url}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        authorization: `Basic ${Buffer.from(`opencode:${service.password}`).toString("base64")}`,
        "content-type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
    return response.status === 204 ? null : response.json();
  }
  async function records(suffix = "") {
    const contents = await readFile(env.S1_LOG + suffix, "utf8").catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return "";
        throw error;
      },
    );
    return contents
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  }
  /** Loads the plugin in the root Location and waits until cc-proxy's Claude models are listed. */
  async function claudeReady() {
    const query = `?location[directory]=${encodeURIComponent(root)}`;
    await call(`/api/integration${query}`);
    await until(async () => JSON.stringify(await call(`/api/model${query}`)).includes('"sonnet"'));
  }
  return {
    root,
    env,
    get client() {
      return service.client;
    },
    call,
    records,
    claudeReady,
    /**
     * Start the next case of a shared service as a fresh start would: the fakes' logs empty and their
     * switches back, the config as first written, and the Location loaded anew.
     */
    async reset() {
      for (const name of await readdir(root))
        if (name.startsWith("claude.jsonl")) await rm(join(root, name), { force: true });
      await writeFile(env.S1_PROXY_STATE, "online");
      await writeFile(env.S1_FAIL_PROBES, "0");
      await writeFile(env.S1_RESULT_ERROR, "");
      await writeFile(env.S1_OUTPUT_TOKENS, "");
      online = true;
      await writeFile(configFile, startConfig);
      await service.client.location.reload();
      await claudeReady();
    },
    /** Creates a Claude Sonnet session in the root Location; `body` adds or overrides fields. */
    async claudeSession(body: Record<string, unknown> = {}): Promise<string> {
      const model = { providerID: "claude-agent", id: "sonnet" };
      return (await call("/api/session", { location: { directory: root }, model, ...body })).data
        .id;
    },
    get connections() {
      return connections;
    },
    switch(sessionID: string) {
      for (const subscriber of subscribers)
        subscriber.enqueue(
          encoder.encode(
            `event: session.switch\ndata: ${JSON.stringify({ type: "session.switch", sessionKey: sessionID, from: "A", to: "B", reason: "test", at: Date.now() })}\n\n`,
          ),
        );
    },
    disconnectEvents() {
      online = false;
      for (const subscriber of subscribers) subscriber.close();
      subscribers.clear();
    },
    async proxyAvailable(available: boolean) {
      await writeFile(env.S1_PROXY_STATE, available ? "online" : "offline");
    },
    async automationsEnabled(enabled: boolean) {
      const file = join(service.root, "config/opencode/opencode.json");
      const config = JSON.parse(await readFile(file, "utf8"));
      config.automations = enabled;
      await writeFile(file, JSON.stringify(config));
    },
    /** `between` runs while OpenCode is stopped, for edits to its isolated database. */
    async restart(between?: (database: Database) => void) {
      await service.stop();
      if (between) {
        const database = new Database(join(root, "opencode.db"));
        try {
          between(database);
        } finally {
          database.close();
        }
      }
      service = await startOpenCode({
        binary: wrapper,
        plugins,
        config: options.config,
        ...(options.plain ? { plain: {} } : {}),
      });
    },
    async cleanup() {
      try {
        await service.stop();
      } finally {
        await events.stop(true);
        await rm(root, { recursive: true, force: true });
      }
    },
    [Symbol.asyncDispose]() {
      return this.cleanup();
    },
  };
}

export async function until(condition: () => Promise<boolean>, timeout = 30_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await condition()) return;
    await Bun.sleep(50);
  }
  throw new Error("Isolated OpenCode condition timed out");
}
