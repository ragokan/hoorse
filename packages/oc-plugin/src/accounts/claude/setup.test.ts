import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import type { Plugin } from "@opencode/plugin";
import { standIn } from "../../../test-utils/stand-in";
import { sessionGenerations } from "./events";
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import * as os from "node:os";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { stopRelay } from "./relay";
import { stripMarkers } from "./marker";
import * as remoteModule from "./remote";
import { registerWorkGuidance, WORK_GUIDANCE } from "../../work/guidance";

/** The real follower, captured before any test mocks it: Bun patches the module namespace live, so re-exporting remoteModule after a mock would keep the mock. */
const realFollowRemotePlacement = remoteModule.followRemotePlacement;

const key = Symbol.for("opencode-improved.cc-proxy.v2");
const names = [
  "OPENCODE_TEST_HOME",
  "OPENCODE_IMPROVED_CC_PROXY_PATH",
  "OPENCODE_IMPROVED_CC_PROXY_ROOT",
  "CLAUDE_CONFIG_DIR",
  "CLAUDE_SECURESTORAGE_CONFIG_DIR",
  "OPENCODE_CLAUDE_PATH",
  "CC_PROXY_HOME",
];
// Setup writes process-wide launcher state and environment; every test restores the runner's.
let saved: {
  globals: (readonly [symbol, unknown])[];
  env: (readonly [string, string | undefined])[];
};
beforeEach(() => {
  saved = {
    globals: [key].map((name) => [name, Reflect.get(globalThis, name)] as const),
    env: names.map((name) => [name, process.env[name]] as const),
  };
});
afterEach(async () => {
  await stopRelay();
  for (const [name, value] of saved.globals)
    if (value === undefined) Reflect.deleteProperty(globalThis, name);
    else Reflect.set(globalThis, name, value);
  for (const [name, value] of saved.env)
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
});

const options = {
  ccProxyPath: "fixture-proxy",
  ccProxyHelperHome: "/fixture/helper",
  ccProxyUrl: "http://127.0.0.1:1",
};
/** The launcher a previous source left under the process-global key for `options`. */
function seedLauncher(
  launcher: object = {
    env: {},
    generations: sessionGenerations(),
    subscribers: 1,
    contexts: new Map<symbol, Plugin.Context>(),
    events: { close: async () => {} },
  },
) {
  const entry = JSON.stringify([
    options.ccProxyPath,
    options.ccProxyHelperHome,
    options.ccProxyUrl,
  ]);
  Reflect.set(globalThis, key, new Map([[entry, launcher]]));
}

test("reloading Claude setup reuses an existing launcher without losing independent context leases", async () => {
  process.env.CC_PROXY_HOME = "/fixture/unselected-root";
  // The default root is under the home directory, and Bun reads $HOME once at start. A host's real
  // ~/.cc-proxy must not decide the published options (a remote pool there adds a relay).
  const home = mkdtempSync(join(tmpdir(), "oi-proxy-home-"));
  await mock.module("node:os", () => ({ ...os, homedir: () => home }));
  let streamCloses = 0;
  const hooks: string[] = [];
  const launcher = {
    env: {},
    generations: sessionGenerations(),
    subscribers: 1,
    contexts: new Map<symbol, Plugin.Context>(),
    events: {
      close: async () => {
        streamCloses++;
      },
    },
  };
  seedLauncher(launcher);
  const ctx = standIn<Plugin.Context>({
    options,
    session: {
      hook: async (kind: string) => {
        hooks.push(kind);
      },
    },
    integration: { connection: { active: async () => ({ type: "credential", id: "fixture" }) } },
  });
  let first: (() => Promise<void>) | undefined;
  let second: (() => Promise<void>) | undefined;
  try {
    const { setupClaude } = await import("./setup");
    first = await setupClaude(ctx);
    // Each lease registers its own hooks once: auto-resume and auth feedback on `retry`, `prompt`,
    // auto-resume's `experimental.step`, the four turn hooks, and the `prompt` hook that stamps each
    // prompt's turn. A second lease adds exactly as many, never a duplicate set.
    expect(hooks).toHaveLength(9);
    expect(hooks.filter((kind) => kind === "retry")).toHaveLength(2);
    second = await setupClaude(ctx);
    const published = readFileSync(
      join(dirname(process.env.OPENCODE_CLAUDE_PATH!), "cc-proxy-path"),
      "utf8",
    );
    // Without ccProxyRoot the root stays unpublished, and an empty home has no remote pool and so
    // no relay: the options are the bare path.
    expect(published).toBe("fixture-proxy");
    expect(process.env.OPENCODE_IMPROVED_CC_PROXY_ROOT).toBe(
      saved.env.find(([name]) => name === "OPENCODE_IMPROVED_CC_PROXY_ROOT")?.[1],
    );
    expect(hooks).toHaveLength(18);
    expect(hooks.filter((kind) => kind === "retry")).toHaveLength(4);
    expect(hooks.filter((kind) => kind === "prompt")).toHaveLength(4);
    expect(launcher.subscribers).toBe(3);
    const { contexts } = launcher;
    expect(contexts.size).toBe(2);
    await first();
    expect(contexts.size).toBe(1);
    await second();
    expect(contexts.size).toBe(0);
    expect(launcher.subscribers).toBe(1);
    expect(streamCloses).toBe(0);
  } finally {
    await first?.();
    await second?.();
    await mock.module("node:os", () => os);
    rmSync(home, { recursive: true, force: true });
  }
});

test("a non-owner subscribes to the configured root port without a ccProxyUrl override", async () => {
  const root = mkdtempSync(join(tmpdir(), "oi-proxy-setup-"));
  const seen = Promise.withResolvers<string>();
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    fetch(request) {
      seen.resolve(new URL(request.url).pathname);
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(": private fixture\n\n"));
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      );
    },
  });
  let close: (() => Promise<void>) | undefined;
  try {
    process.env.OPENCODE_TEST_HOME = root;
    Reflect.set(globalThis, key, new Map());
    mkdirSync(join(root, "secrets"));
    writeFileSync(join(root, "secrets/api-token"), "private-fixture-token");
    writeFileSync(
      join(root, "config.json"),
      JSON.stringify({
        port: server.port,
        upstream: "http://127.0.0.1:12345",
      }),
    );
    delete require.cache[require.resolve("./setup")];
    const { setupClaude } = await import("./setup");
    close = await setupClaude(
      standIn<Plugin.Context>({
        options: { ccProxyRoot: root, ccProxyPath: "fixture-proxy" },
        session: { hook: async () => {} },
        integration: {
          connection: { active: async () => ({ type: "credential", id: "fixture" }) },
        },
      }),
    );
    expect(await Promise.race([seen.promise, Bun.sleep(1000).then(() => "not connected")])).toBe(
      "/cc/v1/events",
    );
  } finally {
    await close?.();
    await server.stop(true);
    rmSync(root, { recursive: true, force: true });
  }
});

test("a remote pool host follows no event stream but still launches through cc-proxy", async () => {
  const root = mkdtempSync(join(tmpdir(), "oi-proxy-setup-"));
  const requests: string[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      requests.push(new URL(request.url).pathname);
      return new Response(null, { status: 503 });
    },
  });
  let close: (() => Promise<void>) | undefined;
  try {
    process.env.OPENCODE_TEST_HOME = root;
    Reflect.set(globalThis, key, new Map());
    mkdirSync(join(root, "secrets"));
    writeFileSync(join(root, "secrets/api-token"), "private-fixture-token");
    writeFileSync(
      join(root, "config.json"),
      JSON.stringify({ port: server.port, remotePool: { url: "http://127.0.0.1:1" } }),
    );
    delete require.cache[require.resolve("./setup")];
    const { setupClaude } = await import("./setup");
    close = await setupClaude(
      standIn<Plugin.Context>({
        options: { ccProxyRoot: root, ccProxyPath: "fixture-proxy" },
        session: { hook: async () => {} },
        integration: {
          connection: { active: async () => ({ type: "credential", id: "fixture" }) },
        },
      }),
    );
    const globals: typeof globalThis & { [key]?: Map<string, { events?: unknown }> } = globalThis;
    const launchers = globals[key];
    if (!launchers) throw new Error("Missing launchers");
    expect([...launchers.values()].map((launcher) => launcher.events)).toEqual([undefined]);
    const published = readFileSync(
      join(dirname(process.env.OPENCODE_CLAUDE_PATH!), "cc-proxy-path"),
      "utf8",
    );
    // Launches reach the pool host through this process's loopback relay.
    expect(JSON.parse(published)).toEqual({
      path: "fixture-proxy",
      root,
      relay: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+$/),
    });
    await Bun.sleep(300);
    expect(requests).toEqual([]);
  } finally {
    await close?.();
    await server.stop(true);
    rmSync(root, { recursive: true, force: true });
  }
});

test("a remote pool client keeps one generation across user turns until its placement changes", async () => {
  const root = mkdtempSync(join(tmpdir(), "oi-proxy-setup-"));
  type Handler = (event: {
    sessionID: string;
    options: Record<string, unknown>;
    messages: { id: string; role: string; content: string; metadata: { turnID: string } }[];
  }) => Promise<void>;
  const handlers = new Map<string, Handler>();
  let messages: unknown[] = [];
  let historyReads = 0;
  let placementChanged: (() => void) | undefined;
  let followStops = 0;
  await mock.module("./remote", () => ({
    ...remoteModule,
    followRemotePlacement: (_root: string, _remote: { url: string }, changed: () => void) => {
      placementChanged = changed;
      return () => {
        followStops++;
      };
    },
  }));
  let close: (() => Promise<void>) | undefined;
  try {
    process.env.OPENCODE_TEST_HOME = root;
    Reflect.set(globalThis, key, new Map());
    mkdirSync(join(root, "secrets"));
    writeFileSync(join(root, "secrets/api-token"), "private-fixture-token");
    writeFileSync(
      join(root, "config.json"),
      JSON.stringify({ port: 1, remotePool: { url: "http://127.0.0.1:1" } }),
    );
    delete require.cache[require.resolve("./setup")];
    const { setupClaude } = await import("./setup");
    close = await setupClaude(
      standIn<Plugin.Context>({
        options: { ccProxyRoot: root, ccProxyPath: "fixture-proxy" },
        session: {
          hook: async (kind: string, handler: Handler) => {
            handlers.set(kind, handler);
          },
          get: async () => ({}),
          // The whole history, which grows with the session: no step reads it. `messages` is what a
          // read would return, so only the count tells a read from none.
          context: async () => {
            historyReads++;
            return messages;
          },
        },
        integration: {
          connection: { active: async () => ({ type: "credential", id: "fixture" }) },
        },
      }),
    );
    async function generationAt(messageID: string) {
      messages = [{ id: messageID, type: "user" }];
      // A step as OpenCode hands it to the hook: the messages it assembled, the prompt carrying its stamp.
      const event = {
        sessionID: "ses_remote",
        options: {},
        system: [] as { text: string }[],
        messages: [
          { id: messageID, role: "user", content: "Reply OK.", metadata: { turnID: messageID } },
        ],
      };
      await handlers.get("context")!(event);
      return stripMarkers([], event.system[0].text).routing?.generation;
    }
    const first = await generationAt("m1");
    expect(first).toBe(0);
    // Same turn, then the next user turn: a remote client has no event stream by design, so
    // neither may bump the marker and respawn Claude.
    expect(await generationAt("m1")).toBe(first);
    expect(await generationAt("m2")).toBe(first);
    expect(placementChanged).toBeDefined();
    placementChanged!();
    // The handoff waits for a new user turn, like a local reconnect.
    expect(await generationAt("m2")).toBe(first);
    expect(await generationAt("m3")).toBe(first! + 1);
    expect(await generationAt("m4")).toBe(first! + 1);
    expect(historyReads).toBe(0);
    await close();
    expect(followStops).toBe(1);
  } finally {
    await close?.();
    await mock.module("./remote", () => ({
      ...remoteModule,
      followRemotePlacement: realFollowRemotePlacement,
    }));
    delete require.cache[require.resolve("./setup")];
    rmSync(root, { recursive: true, force: true });
  }
});

test("closing Claude setup joins its connection check and nothing mutates after it returns", async () => {
  process.env.CC_PROXY_HOME = "/fixture/unselected-root";
  seedLauncher();
  const entered = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  const mutations: string[] = [];
  const ctx = standIn<Plugin.Context>({
    options,
    session: { hook: async () => {} },
    integration: {
      connection: { active: async () => null },
      list: async () => {
        entered.resolve();
        await gate.promise;
        return { data: [{ id: "claude-agent" }] };
      },
      connect: { external: async () => mutations.push("connect") },
    },
  });
  let close: (() => Promise<void>) | undefined;
  try {
    const { setupClaude } = await import("./setup");
    close = await setupClaude(ctx);
    await entered.promise;
    const closing = close();
    gate.resolve();
    await closing;
    await Bun.sleep(20);
    expect(mutations).toEqual([]);
  } finally {
    gate.resolve();
    await close?.();
  }
});

test("Claude setup waits for its integration to appear without blocking plugin activation", async () => {
  seedLauncher();
  const connected = Promise.withResolvers<void>();
  let active = false;
  let reads = 0;
  const { setupClaude } = await import("./setup");
  const close = await setupClaude(
    standIn<Plugin.Context>({
      options,
      session: { hook: async () => {} },
      integration: {
        connection: { active: async () => (active ? { type: "credential", id: "fixture" } : null) },
        list: async () => ({
          data: ++reads > 1 ? [{ id: "claude-agent" }] : [{ id: "a-different-integration" }],
        }),
        connect: {
          external: async () => {
            expect(reads).toBeGreaterThan(1);
            active = true;
            connected.resolve();
          },
        },
      },
    }),
  );
  try {
    expect(active).toBe(false);
    await connected.promise;
    expect(active).toBe(true);
  } finally {
    await close();
  }
});

for (const order of ["guidance first", "guidance last"] as const)
  test(`the routing marker and the Work guidance both reach Claude with ${order}`, async () => {
    const root = mkdtempSync(join(tmpdir(), "oi-proxy-setup-"));
    type Handler = (event: {
      sessionID: string;
      system: { type: string; text: string }[];
      messages: unknown[];
      tools: Record<string, unknown>;
    }) => unknown;
    const hooks: { kind: string; handler: Handler }[] = [];
    let close: (() => Promise<void>) | undefined;
    let release: (() => void) | undefined;
    try {
      process.env.OPENCODE_TEST_HOME = root;
      Reflect.set(globalThis, key, new Map());
      mkdirSync(join(root, "secrets"));
      writeFileSync(join(root, "secrets/api-token"), "private-fixture-token");
      writeFileSync(
        join(root, "config.json"),
        JSON.stringify({ port: 1, remotePool: { url: "http://127.0.0.1:1" } }),
      );
      delete require.cache[require.resolve("./setup")];
      const { setupClaude } = await import("./setup");
      const ctx = standIn<Plugin.Context>({
        options: { ccProxyRoot: root, ccProxyPath: "fixture-proxy" },
        session: {
          hook: async (kind: string, handler: Handler) => {
            hooks.push({ kind, handler });
            return { dispose() {} };
          },
          get: async () => ({}),
        },
        integration: {
          connection: { active: async () => ({ type: "credential", id: "fixture" }) },
        },
      });
      if (order === "guidance first") release = await registerWorkGuidance(ctx);
      close = await setupClaude(ctx);
      if (order === "guidance last") release = await registerWorkGuidance(ctx);
      // What OpenCode does for a claude-agent request: every hook of the kind, in order.
      async function run(kind: string, tools: Record<string, unknown>) {
        const event = {
          sessionID: "ses_order",
          system: [{ type: "text", text: "base" }],
          messages: [] as unknown[],
          tools,
        };
        for (const hook of hooks) if (hook.kind === kind) await hook.handler(event);
        return event;
      }
      const text = (event: Awaited<ReturnType<typeof run>>) =>
        event.system.map((part) => part.text).join("\n\n");
      const first = await run("context", { needs_user: {} });
      // Each hook adds a part of its own: Claude drops a part's own text when it has metadata, and
      // always the first part, so neither may be written into another one.
      expect(first.system).toHaveLength(3);
      expect(first.system[0].text).toBe("base");
      expect(first.system.map((part) => part.text)).toContain(WORK_GUIDANCE);
      expect(stripMarkers([], text(first)).routing?.sessionID).toBe("ses_order");
      // The same bytes on the next step of the turn.
      const second = await run("context", { needs_user: {} });
      expect(second.system).toEqual(first.system);
      const without = await run("context", { read: {} });
      expect(text(without)).not.toContain("<work-card>");
      expect(stripMarkers([], text(without)).routing?.sessionID).toBe("ses_order");
      // Compaction carries the context request's bytes without the marker, so OpenCode's background
      // summary reads the main turn's prompt cache; title and generate requests carry none.
      const compaction = await run("compaction", { needs_user: {} });
      expect(stripMarkers([], text(compaction)).routing?.sessionID).toBe("ses_order");
      expect(stripMarkers([], text(compaction)).initialize).toBe(
        stripMarkers([], text(first)).initialize,
      );
      expect(text(await run("compaction", { read: {} }))).not.toContain("<work-card>");
      expect(text(await run("title", { needs_user: {} }))).not.toContain("<work-card>");
    } finally {
      release?.();
      await close?.();
      rmSync(root, { recursive: true, force: true });
    }
  });
