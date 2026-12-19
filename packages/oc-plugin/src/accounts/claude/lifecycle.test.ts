import { fixtureKeychain } from "cc-proxy/testing";
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startApp } from "cc-proxy";
import { createCleanup } from "../../runtime/cleanup";
import { pluginService, shutdownPluginService } from "../../runtime/service";
import { proxyOwnerFor } from "./lifecycle";
import { captureProblems } from "../../runtime/fixtures/problems";
import { memoryContext } from "../../runtime/fixtures/storage";
import { ConfigStore } from "cc-proxy/testing";
import { assertIsolatedConfig } from "cc-proxy/control";
import { Database } from "bun:sqlite";
import { StateStore } from "cc-proxy/testing";

const symbols = [
  "opencode-improved.service.v1",
  "opencode-improved.cc-proxy.inprocess.v1",
  "opencode-improved.cc-proxy.owner.v1",
];
let root: string;
let previous: string | undefined;
let app: Awaited<ReturnType<typeof startApp>> | undefined;
let warnings: ReturnType<typeof spyOn<Console, "warn">>;
let previousOwner: string | undefined;
let previousArgv: string[];
let startProxyLifecycle: typeof import("./lifecycle").startProxyLifecycle;
function reloadLifecycle() {
  // Bun normalizes query strings; evict the module to exercise actual top-level capture.
  delete require.cache[require.resolve("./lifecycle")];
  return import("./lifecycle");
}
async function captureRole() {
  Reflect.deleteProperty(globalThis, Symbol.for("opencode-improved.cc-proxy.owner.v1"));
  ({ startProxyLifecycle } = await reloadLifecycle());
}
/** Start dependencies that run the real proxy app and count how often it was started. */
function starter() {
  const deps = {
    starts: 0,
    async start(options: Parameters<typeof startApp>[0]) {
      deps.starts++;
      app = await startApp(options);
      return app;
    },
  };
  return deps;
}
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "oi-proxy-inprocess-"));
  previous = process.env.OPENCODE_TEST_HOME;
  process.env.OPENCODE_TEST_HOME = root;
  previousOwner = process.env.OPENCODE_IMPROVED_CC_PROXY_OWNER;
  process.env.OPENCODE_IMPROVED_CC_PROXY_OWNER = "1";
  previousArgv = process.argv;
  writeFileSync(
    join(root, "config.json"),
    JSON.stringify({
      port: 0,
      upstream: "http://127.0.0.1:12345",
    }),
  );
  warnings = spyOn(console, "warn").mockImplementation(() => {});
  await captureRole();
});
afterEach(async () => {
  await shutdownPluginService();
  await app?.stop();
  app = undefined;
  for (const key of symbols) Reflect.deleteProperty(globalThis, Symbol.for(key));
  warnings.mockRestore();
  if (previous === undefined) delete process.env.OPENCODE_TEST_HOME;
  else process.env.OPENCODE_TEST_HOME = previous;
  if (previousOwner === undefined) delete process.env.OPENCODE_IMPROVED_CC_PROXY_OWNER;
  else process.env.OPENCODE_IMPROVED_CC_PROXY_OWNER = previousOwner;
  process.argv = previousArgv;
  rmSync(root, { recursive: true, force: true });
});
const free = async (port: number) => {
  const server = Bun.serve({ hostname: "127.0.0.1", port, fetch: () => new Response() });
  const actual = server.port!;
  await server.stop(true);
  return actual;
};

const nativeArgv = (...args: string[]) => ["bun", "/$bunfs/root/opencode", ...args];
test.each([
  { args: ["serve"], expected: "owner" },
  { args: ["serve", "--service"], expected: "owner" },
  { args: ["--print-logs", "serve", "--service"], expected: "owner" },
  { args: ["--log-level", "warn", "--print-logs", "serve"], expected: "owner" },
  { args: ["--log-level=warn", "serve", "--port", "0"], expected: "owner" },
  { args: ["--wizard", "serve"], expected: "owner" },
  { args: ["serve", "--stdio", "--port", "0"], expected: "non-owner" },
  { args: ["--log-level", "warn", "serve", "--stdio"], expected: "non-owner" },
  { args: ["serve", "--stdio=true"], expected: "non-owner" },
  { args: ["serve", "--stdio=1"], expected: "non-owner" },
  { args: ["serve", "--stdio=false"], expected: "owner" },
  { args: ["serve", "--stdio=0"], expected: "owner" },
  { args: ["serve", "--no-stdio"], expected: "owner" },
  { args: ["serve", "--service", "--stdio=0"], expected: "owner" },
  { args: ["serve", "--stdio", "false"], expected: "owner" },
  { args: ["serve", "--stdio", "1"], expected: "non-owner" },
  { args: ["serve", "--stdio=off"], expected: "owner" },
  { args: ["serve", "--stdio", "n"], expected: "owner" },
  { args: ["serve", "--stdio", "yes"], expected: "non-owner" },
  { args: ["serve", "--stdio=FALSE"], expected: "unclassified" },
  { args: ["serve", "--no-stdio=false"], expected: "unclassified" },
  { args: ["serve", "--no-stdio", "false"], expected: "unclassified" },
  { args: ["serve", "--stdio", "--no-stdio"], expected: "unclassified" },
  { args: ["serve", "--cors=--stdio"], expected: "owner" },
  { args: ["--stdio", "serve"], expected: "unclassified" },
  { args: ["run"], expected: "non-owner" },
  { args: ["--standalone", "run", "serve"], expected: "non-owner" },
  { args: ["models", "serve"], expected: "non-owner" },
  { args: ["stats"], expected: "non-owner" },
  { args: ["mcp", "serve"], expected: "non-owner" },
  { args: [], expected: "non-owner" },
  { args: ["/project/serve"], expected: "non-owner" },
  { args: ["--", "serve"], expected: "non-owner" },
  { args: ["--prompt", "serve"], expected: "non-owner" },
  { args: ["--server", "serve"], expected: "non-owner" },
  { args: ["--session", "serve"], expected: "non-owner" },
  { args: ["-s", "serve"], expected: "non-owner" },
  { args: ["--log-level", "serve"], expected: "non-owner" },
  { args: ["--log-level"], expected: "unclassified" },
  { args: ["--future-option", "serve"], expected: "unclassified" },
  { args: ["future-command", "serve"], expected: "unclassified" },
  { args: ["--future-option=value", "serve"], expected: "owner" },
  { args: ["--future-option=serve", "run"], expected: "non-owner" },
  { args: ["--future-option=value", "serve", "--stdio"], expected: "non-owner" },
])("ownership parser $args -> $expected", ({ args, expected }) => {
  expect(proxyOwnerFor(nativeArgv(...args))).toBe(expected);
});

test.each([
  { args: ["serve"] },
  { args: ["serve", "--service"] },
  { args: ["serve", "--stdio", "--port", "0"] },
  { args: ["run"] },
  { args: ["models"] },
  { args: [] },
  { args: ["--future-option", "serve"] },
])("ownership overrides win in both directions: $args", ({ args }) => {
  const argv = nativeArgv(...args);
  expect(proxyOwnerFor(argv, "1")).toBe("owner");
  expect(proxyOwnerFor(argv, "0")).toBe("non-owner");
});

test("external is a non-owner role: this process reads a pool host's pool and owns none", () => {
  expect(proxyOwnerFor(nativeArgv("serve"), "external")).toBe("non-owner");
  expect(proxyOwnerFor(nativeArgv("serve", "--service"), "external")).toBe("non-owner");
});

test("external activation reads the pool host that ccProxyUrl or config.json names, and starts no proxy", async () => {
  process.argv = nativeArgv("serve", "--service");
  process.env.OPENCODE_IMPROVED_CC_PROXY_OWNER = "external";
  writeFileSync(
    join(root, "config.json"),
    JSON.stringify({ port: 45678, upstream: "http://127.0.0.1:12345" }),
  );
  Reflect.deleteProperty(globalThis, Symbol.for("opencode-improved.cc-proxy.owner.v1"));
  const lifecycle = await reloadLifecycle();
  const deps = starter();
  expect(lifecycle.activeProxyPool()).toBeUndefined();
  let changes = 0;
  lifecycle.observeProxyPool(() => changes++);
  expect(await lifecycle.startProxyLifecycle({ ccProxyRoot: root }, deps)).toBe("started");
  expect(await lifecycle.startProxyLifecycle({ ccProxyRoot: root }, deps)).toBe("started");
  expect(deps.starts).toBe(0);
  expect(changes).toBe(1);
  expect(await lifecycle.activeProxyUrl()).toBe("http://127.0.0.1:45678");
  const pool = lifecycle.activeProxyPool()!;
  expect(typeof pool.refresh).toBe("function");
  expect(await lifecycle.readyProxyPool(10)).toBe(pool);
  expect(existsSync(join(root, "state.sqlite"))).toBe(false);
  expect(warnings).not.toHaveBeenCalled();
});

test("external activation prefers ccProxyUrl, and fails with a problem when it has no port to read", async () => {
  process.argv = nativeArgv("serve", "--service");
  process.env.OPENCODE_IMPROVED_CC_PROXY_OWNER = "external";
  Reflect.deleteProperty(globalThis, Symbol.for("opencode-improved.cc-proxy.owner.v1"));
  let lifecycle = await reloadLifecycle();
  expect(
    await lifecycle.startProxyLifecycle(
      { ccProxyRoot: root, ccProxyUrl: "http://127.0.0.1:45679" },
      starter(),
    ),
  ).toBe("started");
  expect(await lifecycle.activeProxyUrl()).toBe("http://127.0.0.1:45679");
  // No config.json to read the port from.
  Reflect.deleteProperty(globalThis, Symbol.for("opencode-improved.cc-proxy.inprocess.v1"));
  Reflect.deleteProperty(globalThis, Symbol.for("opencode-improved.cc-proxy.owner.v1"));
  rmSync(join(root, "config.json"));
  const problems = captureProblems();
  lifecycle = await reloadLifecycle();
  expect(
    await lifecycle.startProxyLifecycle(
      { ccProxyRoot: root },
      { context: memoryContext(), ...starter() },
    ),
  ).toBe("failed");
  expect(lifecycle.activeProxyPool()).toBeUndefined();
  expect(problems().map((p) => p.code)).toEqual(["cc-proxy.activation"]);
});

test("unrecognized override values retain automatic role detection", () => {
  expect(proxyOwnerFor(nativeArgv("serve"), "yes")).toBe("owner");
  expect(proxyOwnerFor(nativeArgv("serve", "--stdio"), "yes")).toBe("non-owner");
});

test.each([
  { args: ["serve", "--service"], expected: "started" },
  { args: ["--log-level", "warn", "serve"], expected: "started" },
  { args: ["serve", "--stdio", "--port", "0"], expected: "off" },
  { args: ["--standalone", "models"], expected: "off" },
])(
  "automatic process role gates activation without warnings: $args",
  async ({ args, expected }) => {
    process.argv = nativeArgv(...args);
    delete process.env.OPENCODE_IMPROVED_CC_PROXY_OWNER;
    await captureRole();
    const deps = starter();
    expect(await startProxyLifecycle({ ccProxyRoot: root }, deps)).toBe(expected);
    expect(deps.starts).toBe(expected === "started" ? 1 : 0);
    if (expected === "off") {
      expect(warnings).not.toHaveBeenCalled();
      expect(existsSync(join(root, "state.sqlite"))).toBe(false);
    }
  },
);

test.each(["1", "0"])(
  "override %s is consumed and retained across reload without child inheritance",
  async (override) => {
    process.argv =
      override === "1" ? nativeArgv("serve", "--stdio") : nativeArgv("serve", "--service");
    process.env.OPENCODE_IMPROVED_CC_PROXY_OWNER = override;
    await captureRole();
    // No setup call has run yet: import must consume the override before children can spawn.
    expect(process.env.OPENCODE_IMPROVED_CC_PROXY_OWNER).toBeUndefined();
    const expected = override === "1" ? "started" : "off";
    const child = Bun.spawn(
      [
        process.execPath,
        "--eval",
        "console.log(process.env.OPENCODE_IMPROVED_CC_PROXY_OWNER ?? 'absent')",
      ],
      {
        env: process.env,
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    expect(await new Response(child.stdout).text()).toBe("absent\n");
    expect(await child.exited).toBe(0);
    expect(await startProxyLifecycle({ ccProxyRoot: root })).toBe(expected);
    if (override === "0") expect(warnings).not.toHaveBeenCalled();
    process.env.OPENCODE_IMPROVED_CC_PROXY_OWNER = override === "1" ? "0" : "1";
    const reload = await reloadLifecycle();
    expect(process.env.OPENCODE_IMPROVED_CC_PROXY_OWNER).toBeUndefined();
    expect(await reload.startProxyLifecycle({ ccProxyRoot: root })).toBe(expected);
  },
);

test("a non-owner launches through the running proxy without attempting activation or warning", async () => {
  const home = join(root, "account");
  const binary = join(root, "fake-claude");
  mkdirSync(home);
  // A launch only hands out a home with a usable stored login: a synthetic one, never a real login.
  writeFileSync(
    join(home, ".credentials.json"),
    JSON.stringify({
      claudeAiOauth: { accessToken: "fixture-token", expiresAt: Date.now() + 86_400_000 },
    }),
    { mode: 0o600 },
  );
  writeFileSync(
    binary,
    `#!${process.execPath}
console.log(JSON.stringify({ base: process.env.ANTHROPIC_BASE_URL, home: process.env.CLAUDE_CONFIG_DIR }));
`,
    { mode: 0o700 },
  );
  const config = new ConfigStore(join(root, "config.json"), 0);
  config.update((value) => {
    value.claudePath = binary;
    value.accounts = [{ id: "one", label: "One", home, enabled: true, order: 0 }];
  });
  const state = new StateStore(join(root, "state.sqlite"));
  state.setIdentity("one", {
    accountUuid: crypto.randomUUID(),
    deviceId: null,
    email: null,
    orgUuid: null,
    plan: "synthetic",
    verifiedAt: Date.now(),
  });
  state.close();
  app = await startApp({
    paths: (await import("cc-proxy/control")).resolvePaths(root),
    backgroundModels: true,
    readKeychain: fixtureKeychain,
  });
  config.update((value) => {
    value.port = app!.port;
  });
  const child = Bun.spawn(
    [
      process.execPath,
      "--eval",
      `
    import { startProxyLifecycle } from ${JSON.stringify(join(import.meta.dir, "lifecycle.ts"))};
    import { runCli } from ${JSON.stringify(import.meta.resolve("cc-proxy/cli"))};
    import { resolvePaths } from ${JSON.stringify(import.meta.resolve("cc-proxy/control"))};
    const root = ${JSON.stringify(root)};
    const status = await startProxyLifecycle({ ccProxyRoot: root }, {
      start() { throw new Error("non-owner attempted activation"); },
    });
    if (status !== "off") throw new Error("non-owner was not off");
    process.exitCode = await runCli(["run", "--session", "non-owner"], { paths: resolvePaths(root) });
  `,
    ],
    {
      env: {
        PATH: process.env.PATH,
        HOME: root,
        OPENCODE_TEST_HOME: root,
        OPENCODE_IMPROVED_CC_PROXY_OWNER: "0",
      },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const [code, output, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  expect(stderr).toBe("");
  expect(code).toBe(0);
  expect(JSON.parse(output)).toEqual({ base: `http://127.0.0.1:${app.port}`, home });
  const pinned = new StateStore(join(root, "state.sqlite"));
  try {
    expect(pinned.getSession("non-owner")?.accountId).toBe("one");
  } finally {
    pinned.close();
  }
});

test("SQLite schema contention retries activation and closes each failed database", async () => {
  const db = new Database(join(root, "state.sqlite"));
  db.run("PRAGMA journal_mode=WAL; BEGIN IMMEDIATE");
  const close = spyOn(Database.prototype, "close");
  const deps = starter();
  try {
    expect(await startProxyLifecycle({ ccProxyRoot: root }, { ...deps, retryMs: 10 })).toBe(
      "failed",
    );
    expect(close.mock.calls.length).toBeGreaterThan(0);
    db.run("ROLLBACK");
    const end = Date.now() + 1000;
    const current = () => app;
    while (!current() && Date.now() < end) await Bun.sleep(10);
    expect(deps.starts).toBeGreaterThan(1);
    expect(app).toBeDefined();
  } finally {
    db.close();
    close.mockRestore();
  }
});

test("plugin start is in-process, survives Location cleanup and joins service shutdown", async () => {
  const deps = starter();
  const options = { ccProxyRoot: root };
  expect(await startProxyLifecycle(options, deps)).toBe("started");
  expect(deps.starts).toBe(1);
  expect(app).toBeDefined();
  expect(app!.port).not.toBe(7474);
  await createCleanup().close(); // A Location owner has no release registered for this process owner.
  const otherLoader = await reloadLifecycle();
  expect(await otherLoader.startProxyLifecycle(options, deps)).toBe("started");
  expect(deps.starts).toBe(1);
  expect((await fetch(`http://127.0.0.1:${app!.port}/cc/v1/health`)).status).toBe(401);
  expect(existsSync(join(root, "lifecycle.sqlite"))).toBe(false);
  await shutdownPluginService();
  expect(await free(app!.port)).toBe(app!.port);
  expect(await startProxyLifecycle(options, deps)).toBe("failed");
  expect(deps.starts).toBe(1);
});

test("the proxy's upstream transport carries the image budget", async () => {
  let options: Parameters<typeof startApp>[0] | undefined;
  const deps = starter();
  expect(
    await startProxyLifecycle(
      { ccProxyRoot: root },
      {
        async start(input) {
          options = input;
          return deps.start(input);
        },
      },
    ),
  ).toBe("started");
  const received: string[] = [];
  const upstream = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request) => (received.push(await request.text()), new Response("{}")),
  });
  try {
    const image = {
      type: "image",
      source: { type: "base64", media_type: "image/png", data: "A".repeat(3 << 20) },
    };
    const messages: { role: string; content: Record<string, string | object>[] }[] = [
      { role: "user", content: [{ type: "text", text: "Look" }] },
    ];
    for (const id of ["a", "b", "c", "d"])
      messages.push(
        {
          role: "assistant",
          content: [{ type: "tool_use", id, name: "shot", input: {} }],
        },
        {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: id, content: [image] }],
        },
      );
    await options!.fetch!(`http://127.0.0.1:${upstream.port}/v1/messages`, {
      method: "POST",
      body: new TextEncoder().encode(JSON.stringify({ messages })),
    });
    expect(received[0]).toContain("screenshot removed to keep the request small: shot;");
  } finally {
    await upstream.stop(true);
  }
});

test("activation is explicit and refuses invalid or foreign roots before I/O", async () => {
  expect(await startProxyLifecycle({ ccProxyPath: "/absent/cc-proxy" })).toBe("off");
  expect(await startProxyLifecycle({ ccProxyRoot: true })).toBe("failed");
  expect(await startProxyLifecycle({ ccProxyRoot: "relative" })).toBe("failed");
  const outside = `${root}-foreign`;
  expect(await startProxyLifecycle({ ccProxyRoot: outside })).toBe("failed");
  expect(existsSync(outside)).toBe(false);
  expect(existsSync(join(root, "lifecycle.sqlite"))).toBe(false);
});

test("a remote pool host starts no owner", async () => {
  writeFileSync(
    join(root, "config.json"),
    JSON.stringify({ remotePool: { url: "http://127.0.0.1:1" } }),
  );
  const deps = starter();
  expect(await startProxyLifecycle({ ccProxyRoot: root }, deps)).toBe("off");
  expect(deps.starts).toBe(0);
  expect(warnings).not.toHaveBeenCalled();
});

test("hot reload and changed root retain the first proxy without disruption", async () => {
  const deps = starter();
  await Promise.all([
    startProxyLifecycle({ ccProxyRoot: root }, deps),
    startProxyLifecycle({ ccProxyRoot: root }, deps),
  ]);
  expect(await startProxyLifecycle({ ccProxyRoot: join(root, "other") }, deps)).toBe("started");
  expect(await startProxyLifecycle({}, deps)).toBe("off");
  expect(deps.starts).toBe(1);
  expect(existsSync(join(root, "other"))).toBe(false);
  expect((await fetch(`http://127.0.0.1:${app!.port}/cc/v1/health`)).status).toBe(401);
});

test("shutdown joins late startup, closes its listeners, and never reopens admission", async () => {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const starting = startProxyLifecycle(
    { ccProxyRoot: root },
    {
      async start(options) {
        app = await startApp(options);
        entered.resolve();
        await release.promise;
        return app;
      },
    },
  );
  await entered.promise;
  let stopped = false;
  const stopping = shutdownPluginService().then(() => {
    stopped = true;
    return;
  });
  await Promise.resolve();
  expect(stopped).toBe(false);
  release.resolve();
  expect(await starting).toBe("failed");
  await stopping;
  expect(await free(app!.port)).toBe(app!.port);
});

test("a competing process cannot open state or credentials when the listener is owned", async () => {
  await startProxyLifecycle({ ccProxyRoot: root }, starter());
  writeFileSync(
    join(root, "config.json"),
    JSON.stringify({
      port: app!.port,
      upstream: "http://127.0.0.1:12345",
    }),
  );
  const before = readFileSync(join(root, "state.sqlite"));
  const child = Bun.spawn(
    [
      process.execPath,
      "--eval",
      `
    import { startApp } from ${JSON.stringify(import.meta.resolve("cc-proxy"))};
    import { resolvePaths } from ${JSON.stringify(import.meta.resolve("cc-proxy/control"))};
    try { await startApp({ paths: resolvePaths(${JSON.stringify(root)}) }); process.exitCode = 2; }
    catch { console.log("refused"); }
  `,
    ],
    { env: { ...process.env, OPENCODE_TEST_HOME: root }, stdout: "pipe", stderr: "pipe" },
  );
  expect(await child.exited).toBe(0);
  expect(await new Response(child.stdout).text()).toBe("refused\n");
  expect(await new Response(child.stderr).text()).toBe("");
  expect(readFileSync(join(root, "state.sqlite"))).toEqual(before);
  expect((await fetch(`http://127.0.0.1:${app!.port}/cc/v1/health`)).status).toBe(401);
});

test("transient bind failure retries without another Location and coalesces its incident", async () => {
  const children = spyOn(pluginService(), "child");
  let attempts = 0,
    incidents = 0,
    recovered = 0;
  expect(
    await startProxyLifecycle(
      { ccProxyRoot: root },
      {
        retryMs: 10,
        warn: () => {
          incidents++;
        },
        recovered: () => {
          recovered++;
        },
        async start(options) {
          if (++attempts < 3)
            throw Object.assign(new Error("private bind detail"), {
              code: attempts === 1 ? "EADDRNOTAVAIL" : "EADDRINUSE",
            });
          app = await startApp(options);
          return app;
        },
      },
    ),
  ).toBe("failed");
  const end = Date.now() + 1000;
  const current = () => app;
  while (!current() && Date.now() < end) await Bun.sleep(10);
  expect(attempts).toBe(3);
  expect(incidents).toBe(1);
  expect(recovered).toBe(1);
  expect(children).toHaveBeenCalledTimes(1);
  children.mockRestore();
  expect(await startProxyLifecycle({ ccProxyRoot: root })).toBe("started");
});

test("a real loopback conflict retries without touching state and shutdown cancels backoff", async () => {
  const problems = captureProblems();
  const blocker = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const port = blocker.port!;
  writeFileSync(
    join(root, "config.json"),
    JSON.stringify({
      port,
      upstream: "http://127.0.0.1:12345",
    }),
  );
  const context = memoryContext();
  try {
    expect(await startProxyLifecycle({ ccProxyRoot: root }, { retryMs: 10, context })).toBe(
      "failed",
    );
    const message = `cc-proxy: 127.0.0.1:${port} in use (old cc-proxy job or another OpenCode server); retrying`;
    expect(warnings).toHaveBeenCalledWith(message);
    expect(problems().map(({ code, message: text }) => ({ code, message: text }))).toEqual([
      { code: "cc-proxy.bind", message },
    ]);
    expect(existsSync(join(root, "state.sqlite"))).toBe(false);
    expect(existsSync(join(root, "secrets"))).toBe(false);
    await shutdownPluginService();
    await blocker.stop(true);
    await Bun.sleep(50);
    expect(await free(port)).toBe(port);
    expect(existsSync(join(root, "state.sqlite"))).toBe(false);
    expect(warnings.mock.calls.filter(([line]) => String(line).includes("in use"))).toHaveLength(1);
  } finally {
    await blocker.stop(true);
  }
});

test("unclassified argv warns and records once across Locations and source reload", async () => {
  const problems = captureProblems();
  process.argv = nativeArgv("--future-option", "serve");
  delete process.env.OPENCODE_IMPROVED_CC_PROXY_OWNER;
  await captureRole();
  const context = memoryContext();
  const deps = {
    context,
    start: async () => {
      throw new Error("must not activate");
    },
  };
  expect(await startProxyLifecycle({}, deps)).toBe("off");
  expect(warnings).not.toHaveBeenCalled();
  expect(await startProxyLifecycle({ ccProxyRoot: root }, deps)).toBe("off");
  expect(await startProxyLifecycle({ ccProxyRoot: root }, deps)).toBe("off");
  const reload = await reloadLifecycle();
  expect(await reload.startProxyLifecycle({ ccProxyRoot: root }, deps)).toBe("off");
  const message =
    "cc-proxy: unrecognized OpenCode argv; set OPENCODE_IMPROVED_CC_PROXY_OWNER=1 on the server";
  expect(warnings).toHaveBeenCalledTimes(1);
  expect(warnings).toHaveBeenCalledWith(message);
  expect(problems().map(({ code, message: text }) => ({ code, message: text }))).toEqual([
    { code: "cc-proxy.argv", message },
  ]);
  expect(existsSync(join(root, "state.sqlite"))).toBe(false);
});

test.each(["yes", "", "false"])(
  "invalid override %j warns once without echoing its value",
  async (override) => {
    const problems = captureProblems();
    process.argv = nativeArgv("serve", "--stdio", "--port", "0");
    process.env.OPENCODE_IMPROVED_CC_PROXY_OWNER = override;
    await captureRole();
    const context = memoryContext();
    expect(process.env.OPENCODE_IMPROVED_CC_PROXY_OWNER).toBeUndefined();
    expect(await startProxyLifecycle({ ccProxyRoot: root }, { context })).toBe("off");
    expect(await startProxyLifecycle({ ccProxyRoot: root }, { context })).toBe("off");
    const message =
      "cc-proxy: invalid OPENCODE_IMPROVED_CC_PROXY_OWNER; expected 1, 0 or external; using automatic role detection";
    expect(warnings).toHaveBeenCalledTimes(1);
    expect(warnings).toHaveBeenCalledWith(message);
    expect(problems().map(({ code, message: text }) => ({ code, message: text }))).toEqual([
      { code: "cc-proxy.owner_override", message },
    ]);
  },
);

test("a bind retry followed by a terminal failure reports both incidents and stops", async () => {
  const problems = captureProblems();
  const context = memoryContext();
  let attempts = 0;
  expect(
    await startProxyLifecycle(
      { ccProxyRoot: root },
      {
        context,
        retryMs: 10,
        async start() {
          attempts++;
          if (attempts === 1)
            throw Object.assign(new Error("private bind detail"), { code: "EADDRINUSE" });
          throw new Error("private terminal detail");
        },
      },
    ),
  ).toBe("failed");
  const end = Date.now() + 1000;
  while (problems().length < 2 && Date.now() < end) await Bun.sleep(10);
  expect(attempts).toBe(2);
  expect(warnings).toHaveBeenCalledTimes(2);
  expect(String(warnings.mock.calls[1]?.[0])).toContain("retry stopped");
  expect(problems().map(({ code }) => code)).toEqual(["cc-proxy.bind", "cc-proxy.activation"]);
  expect(JSON.stringify(problems())).not.toContain("private");
  await Bun.sleep(50);
  expect(attempts).toBe(2);
});

test.each([
  { port: 7474 },
  { upstream: "https://api.anthropic.com" },
  { accounts: [{ id: "foreign", home: "/outside-fixture", enabled: true, order: 0 }] },
])(
  "harness rejects copied production configuration before bind or writable state: %j",
  async (override) => {
    const base = JSON.parse(readFileSync(join(root, "config.json"), "utf8"));
    writeFileSync(join(root, "config.json"), JSON.stringify({ ...base, ...override }));
    expect(await startProxyLifecycle({ ccProxyRoot: root })).toBe("failed");
    expect(existsSync(join(root, "state.sqlite"))).toBe(false);
    expect(existsSync(join(root, "secrets"))).toBe(false);
  },
);

test("invalid live fixture edits retain the last safe configuration", () => {
  const config = new ConfigStore(join(root, "config.json"), 0, undefined, assertIsolatedConfig);
  const original = config.current();
  writeFileSync(join(root, "config.json"), JSON.stringify({ port: 7474 }));
  expect(config.current()).toBe(original);
  expect(config.lastError).toBeDefined();
});
