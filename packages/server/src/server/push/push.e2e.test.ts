import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLogger } from "../logger.js";
import type { OpenCodeNativeEvent } from "@hoorse/protocol/opencode";
import { installBoardGh, prNode, type BoardGh } from "hoorse-oc-plugin/src/board/fixtures.js";
import { startOpenCode, type OpenCodeService } from "../../../../../test-utils/opencode.js";
import { startFakeModel } from "../../../../../test-utils/opencode-model.js";
import { OC_PLUGIN_ROOT } from "../../../../../test-utils/opencode-plugin.js";
import { waitFor } from "../../../../../test-utils/bun.js";
import { OpenCodeBridge } from "../../opencode/index.js";
import { openCodeRpcMethods } from "@hoorse/protocol/opencode-rpc-methods";
import { createPushNotifications, type PushNotifications, type PushPayload } from "./index.js";
import { ClientHeartbeatMessageSchema } from "@hoorse/protocol/messages";
import { readSessionAttention } from "@hoorse/protocol/session-notification";
import { createTestHoorseDaemon } from "../test-utils/hoorse-daemon.js";
import { openSessionSocket } from "../test-utils/websocket-client.js";

const childGate = Promise.withResolvers<void>();
const restartGate = Promise.withResolvers<void>();
const model = startFakeModel({
  turns: Array.from({ length: 30 }, () => ({ text: "PUSH_REPLY_SENTINEL password=reply-secret" })),
  scripts: {
    "held-child": [{ text: "Quiet background child", responseGate: childGate.promise }],
    "restart-child": [{ text: "Restart child finished", responseGate: restartGate.promise }],
    // One turn for each session the catch-up case finishes.
    "catch-up": Array.from({ length: 8 }, () => ({ text: "Caught up" })),
    failure: Array.from({ length: 3 }, () => ({
      error: { message: "Model rejected request. password=error-secret", status: 400 },
    })),
    "orphan-failure": Array.from({ length: 3 }, () => ({
      error: { message: "Orphan fixture failure", status: 400 },
    })),
    "slow-parent-failure": Array.from({ length: 3 }, () => ({
      error: { message: "Slow parent fixture failure", status: 400 },
    })),
  },
});
let service: OpenCodeService;
let bridge: OpenCodeBridge;
let serviceFile: string;
const events: OpenCodeNativeEvent[] = [];
const consumers: PushNotifications[] = [];

beforeAll(async () => {
  service = await startOpenCode({
    config: model.config,
    plugins: [OC_PLUGIN_ROOT],
    managed: true,
  });
  serviceFile = join(service.root, "test-service.json");
  await writeFile(
    serviceFile,
    JSON.stringify({
      id: "push-test",
      url: service.url,
      password: service.password,
      version: (await service.client.server.info()).version,
      pid: service.pid,
    }),
  );
  bridge = new OpenCodeBridge({
    serviceFile,
    rpcMethods: openCodeRpcMethods,
    controlFolder: service.directory,
  });
  bridge.observeEvents((event) => events.push(event));
  await waitFor(
    async () => {
      await service.client.session.create({ location: { directory: service.directory } });
      expect(events.some((event) => event.type === "session.created")).toBe(true);
    },
    { timeout: 10_000, interval: 50 },
  );
});

afterEach(async () => {
  for (const consumer of consumers.splice(0)) await consumer.close();
});

afterAll(async () => {
  await bridge?.close();
  await service?.stop();
  await model.stop();
  const board = await boardHost?.catch(() => undefined);
  await board?.gh.stop();
  await board?.service.stop();
  if (board) await rm(board.root, { recursive: true, force: true });
});

/**
 * A second OpenCode with the plugin, a fake `gh` first on PATH and a fake GitHub, answering My work
 * with one of mira's pull requests whose checks fail. The Board alerts read it through the real plugin.
 */
let boardHost:
  | Promise<{ service: OpenCodeService; serviceFile: string; gh: BoardGh; root: string }>
  | undefined;
function boardService() {
  boardHost ??= (async () => {
    const root = await mkdtemp(join(tmpdir(), "hoorse-board-alerts-"));
    const gh = installBoardGh(join(root, "bin"), {
      login: "mira",
      mine: {
        authored: [
          prNode({
            number: 702,
            repo: "northwind/harbor",
            author: "mira",
            title: "Fix the aurora loader password=hunter2",
            checks: [{ name: "Vercel – harbor", conclusion: "FAILURE" }],
            reviewDecision: "REVIEW_REQUIRED",
          }),
        ],
      },
    });
    // Plain serve, since the plugin finds the fake GitHub through the environment it is started with.
    const board = await startOpenCode({
      config: model.config,
      plugins: [OC_PLUGIN_ROOT],
      plain: { env: gh.env },
    });
    const boardServiceFile = join(board.root, "test-service.json");
    await writeFile(
      boardServiceFile,
      JSON.stringify({
        id: "board-alerts-test",
        url: board.url,
        password: board.password,
        version: (await board.client.server.info()).version,
        pid: board.pid,
      }),
    );
    return { service: board, serviceFile: boardServiceFile, gh, root };
  })();
  return boardHost;
}

/** A daemon on the Board service whose alert state already holds mira's empty baseline, so the first read alerts. */
async function boardDaemon(expoPushBaseUrl: string) {
  const board = await boardService();
  const root = await mkdtemp(join(board.root, "daemon-"));
  await mkdir(join(root, ".hoorse"), { recursive: true });
  await writeFile(
    join(root, ".hoorse", "board-alerts.json"),
    JSON.stringify({ v: 1, login: "mira", keys: [] }),
  );
  const daemon = await createTestHoorseDaemon({
    hoorseHomeRoot: root,
    cleanup: false,
    opencodeBridge: { serviceFile: board.serviceFile, controlFolder: board.service.directory },
    expoPushBaseUrl,
  });
  return { daemon, board };
}

test("a phone that asked gets one Board alert through the real plugin, and a phone that didn't gets none", async () => {
  const pushes: unknown[][] = [];
  const expo = Bun.serve({
    development: true,
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const messages: unknown[] = await request.json();
      pushes.push(messages);
      return Response.json({ data: [{ status: "ok", id: "ticket" }] });
    },
  });
  let started: Awaited<ReturnType<typeof boardDaemon>> | undefined;
  let socket: Awaited<ReturnType<typeof openSessionSocket>> | undefined;
  try {
    started = await boardDaemon(`http://127.0.0.1:${expo.port}`);
    const { daemon } = started;
    socket = await openSessionSocket(daemon.port);
    socket.send({ type: "register_push_token", token: "ExponentPushToken[plain-device]" });
    socket.send({
      type: "register_push_token",
      token: "ExponentPushToken[board-device]",
      boardAlerts: true,
    });
    socket.send({ type: "ping", requestId: "registered" });
    await socket.reply("pong", "registered");
    await waitFor(() => expect(pushes).toHaveLength(1), { timeout: 30_000 });
    expect(pushes).toEqual([
      [
        {
          to: "ExponentPushToken[board-device]",
          title: "Checks failed on your pull request",
          body: "#702 Fix the aurora loader password=[redacted] · harbor",
          sound: "default",
          priority: "high",
          data: { serverId: daemon.daemon.getServerId(), board: "northwind/harbor#702" },
        },
      ],
    ]);
    expect(
      JSON.parse(await readFile(join(daemon.hoorseHome, "board-alerts.json"), "utf8")),
    ).toEqual({
      v: 1,
      login: "mira",
      keys: ["northwind/harbor#702|checks-failing"],
    });
    expect(JSON.stringify(pushes)).not.toContain("hunter2");
  } finally {
    await socket?.close();
    await started?.daemon.close();
    await expo.stop(true);
  }
}, 90_000);

test("a desktop that asked gets the Board alert on the wire as notifications.board", async () => {
  const pushes: unknown[] = [];
  const expo = Bun.serve({
    development: true,
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      pushes.push(await request.json());
      return Response.json({ data: [{ status: "ok", id: "ticket" }] });
    },
  });
  let started: Awaited<ReturnType<typeof boardDaemon>> | undefined;
  let socket: Awaited<ReturnType<typeof openSessionSocket>> | undefined;
  try {
    started = await boardDaemon(`http://127.0.0.1:${expo.port}`);
    socket = await openSessionSocket(started.daemon.port);
    socket.send({
      type: "client_heartbeat",
      deviceType: "web",
      appVisible: true,
      lastActivityAt: new Date().toISOString(),
      completionNotifications: true,
      boardNotifications: true,
    });
    socket.send({ type: "ping", requestId: "present" });
    await socket.reply("pong", "present");
    const messages = socket.messages;
    await waitFor(
      () => expect(messages.some((message) => message.type === "notifications.board")).toBe(true),
      { timeout: 30_000 },
    );
    expect(messages.find((message) => message.type === "notifications.board")).toMatchObject({
      type: "notifications.board",
      payload: {
        notification: {
          title: "Checks failed on your pull request",
          body: "#702 Fix the aurora loader password=[redacted] · harbor",
          data: { serverId: started.daemon.daemon.getServerId(), board: "northwind/harbor#702" },
        },
      },
    });
    expect(pushes).toEqual([]);
  } finally {
    await socket?.close();
    await started?.daemon.close();
    await expo.stop(true);
  }
}, 90_000);

function attention(
  options: {
    now?: () => number;
    bridge?: Pick<OpenCodeBridge, "observeEvents" | "call">;
    home?: string;
  } = {},
) {
  const deliveries: PushPayload[] = [];
  const notifications = createPushNotifications({
    logger: createLogger({ level: "silent" }),
    // Each consumer owns its home: a shared pending outbox would hand one case's retained
    // completions to the next case's consumer.
    filePath: join(options.home ?? mkdtempSync(join(service.root, "push-")), "push-tokens.json"),
    opencode: { bridge: options.bridge ?? bridge, serverId: "push-host" },
    now: options.now,
    deliver: async (_tokens, payload) => {
      deliveries.push(payload);
    },
  });
  consumers.push(notifications);
  notifications.renew("ExponentPushToken[test-device]");
  return { notifications, deliveries };
}

async function finish(sessionID: string, outcome = "succeeded") {
  const before = events.length;
  await service.client.session.prompt({ sessionID, text: "Private prompt" });
  await service.client.experimental.session.wait(
    { sessionID },
    { signal: AbortSignal.timeout(10_000) },
  );
  await waitFor(
    () =>
      expect(events.slice(before)).toContainEqual(
        expect.objectContaining({
          type: `session.execution.${outcome}`,
          data: expect.objectContaining({ sessionID }),
        }),
      ),
    { timeout: 10_000 },
  );
}

test.each(["succeeded", "failed"])(
  "a stale parentID does not silence %s when the native parent read returns 404",
  async (outcome) => {
    const orphan = await service.client.session.create({
      title: "Orphan failure",
      location: { directory: service.directory },
      ...(outcome === "failed"
        ? { model: { providerID: "hoorse-test", id: "orphan-failure" } }
        : {}),
    });
    let parentReads = 0;
    const { notifications, deliveries } = attention({
      bridge: {
        observeEvents: bridge.observeEvents.bind(bridge),
        async call(...args) {
          if (args[1].path === "/api/session/ses_missing_orphan_parent") parentReads++;
          const reply = await bridge.call(...args);
          if (args[1].path === `/api/session/${orphan.id}` && reply.payload.status === 200) {
            const body = reply.payload.body;
            if (
              body.encoding !== "json" ||
              typeof body.data !== "object" ||
              body.data === null ||
              !("data" in body.data) ||
              typeof body.data.data !== "object" ||
              body.data.data === null
            )
              throw new Error("Expected the native session response");
            return {
              ...reply,
              payload: {
                ...reply.payload,
                body: {
                  encoding: "json" as const,
                  data: { data: { ...body.data.data, parentID: "ses_missing_orphan_parent" } },
                },
              },
            };
          }
          return reply;
        },
      },
    });
    await finish(orphan.id, outcome);
    // The execution event precedes the daemon's native ancestry and settlement reads.
    await waitFor(() => expect(deliveries).toHaveLength(1), { timeout: 10_000 });
    await notifications.close();
    expect(parentReads).toBe(1);
    expect(deliveries[0]?.title).toBe(
      `Session ${outcome === "failed" ? "failed" : "completed"}: Orphan failure`,
    );
  },
  25_000,
);

test("a native child's failure stays quiet when its existing parent's read exceeds the deadline", async () => {
  const parent = await service.client.session.create({
    title: "Slow parent",
    location: { directory: service.directory },
  });
  const child = await service.client.session.create({
    title: "Quiet child",
    parentID: parent.id,
    model: { providerID: "hoorse-test", id: "slow-parent-failure" },
  });
  const marker = await service.client.session.create({
    title: "Queue marker",
    location: { directory: service.directory },
  });
  let parentReads = 0;
  const aborted = Promise.withResolvers<void>();
  const { notifications, deliveries } = attention({
    bridge: {
      observeEvents(listener) {
        return bridge.observeEvents((event) => {
          const notice = readSessionAttention(event);
          if (!notice || notice.sessionID !== parent.id) listener(event);
        });
      },
      async call(...args) {
        if (args[1].path === `/api/session/${parent.id}`) {
          parentReads++;
          const signal = args[2]!;
          await new Promise<void>((resolve) => {
            if (signal.aborted) resolve();
            else signal.addEventListener("abort", () => resolve(), { once: true });
          });
          aborted.resolve();
        }
        return bridge.call(...args);
      },
    },
  });
  await finish(child.id, "failed");
  await aborted.promise;
  // A different session's form drains behind the failure without superseding it.
  await service.client.session.form.create({
    sessionID: marker.id,
    title: "Human input",
    metadata: { humanOnly: true },
    fields: [{ key: "answer", type: "string" }],
  });
  await waitFor(() =>
    expect(deliveries.some((item) => item.title === "Needs You: Queue marker")).toBe(true),
  );
  await notifications.close();
  expect(deliveries.filter((item) => item.title === "Session failed: Quiet child")).toHaveLength(0);
  expect(parentReads).toBe(1);
  expect(deliveries.filter((item) => item.title === "Needs You: Queue marker")).toHaveLength(1);
});

test("an idle desktop-only sender receives one daemon completion after native settlement", async () => {
  const { notifications, deliveries } = attention();
  notifications.revoke("ExponentPushToken[test-device]");
  const desktop: PushPayload[] = [];
  notifications.heartbeat(
    {},
    {
      deviceType: "web",
      appVisible: false,
      lastActivityAt: new Date(Date.now() - 240_000).toISOString(),
      completionNotifications: true,
    },
    async (message) => {
      desktop.push(message.payload.notification);
      return true;
    },
  );
  const session = await service.client.session.create({
    title: "Idle desktop",
    location: { directory: service.directory },
  });
  await finish(session.id);
  await waitFor(() => expect(desktop).toHaveLength(1));
  await notifications.close();
  expect(desktop[0]?.title).toBe("Session completed: Idle desktop");
  expect(deliveries).toEqual([]);
});

test("a quiet native background child eventually notifies its parent without another parent turn", async () => {
  const parent = await service.client.session.create({
    title: "Work batch",
    location: { directory: service.directory },
  });
  const child = await service.client.session.create({
    parentID: parent.id,
    model: { providerID: "hoorse-test", id: "held-child" },
  });
  let proofs = 0;
  const first = attention({
    bridge: {
      observeEvents: bridge.observeEvents.bind(bridge),
      async call(...args) {
        if (args[1].path.endsWith("/sessions.settlement")) proofs++;
        return bridge.call(...args);
      },
    },
  });
  try {
    await service.client.session.prompt({ sessionID: child.id, text: "Wait for release" });
    await waitFor(() =>
      expect(model.requests.some((request) => request.model === "held-child")).toBe(true),
    );
    await finish(parent.id);
    await waitFor(() => expect(proofs).toBeGreaterThan(0));
    expect(first.deliveries).toEqual([]);
    childGate.resolve();
    await service.client.experimental.session.wait({ sessionID: child.id });
    await waitFor(() => expect(first.deliveries).toHaveLength(1), { timeout: 5_000 });
    await first.notifications.close();
    expect(first.deliveries).toHaveLength(1);
    expect(first.deliveries[0]?.title).toBe("Session completed: Work batch");
    expect(first.deliveries[0]?.data?.sessionID).toBe(parent.id);
    expect(
      (await service.client.session.context({ sessionID: parent.id })).filter(
        (message) => message.type === "user",
      ),
    ).toHaveLength(1);
  } finally {
    childGate.resolve();
  }
});

test("private daemon restart retains a quiet parent's completion for a desktop that connects later", async () => {
  const pushes: unknown[] = [];
  const expo = Bun.serve({
    development: true,
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      pushes.push(await request.json());
      return Response.json({ data: [{ status: "ok", id: "ticket" }] });
    },
  });
  const root = join(service.root, "restart-daemon");
  const config = {
    hoorseHomeRoot: root,
    cleanup: false,
    opencodeBridge: { serviceFile, controlFolder: service.directory },
    expoPushBaseUrl: `http://127.0.0.1:${expo.port}`,
  };
  let daemon: Awaited<ReturnType<typeof createTestHoorseDaemon>> | undefined;
  let socket: Awaited<ReturnType<typeof openSessionSocket>> | undefined;
  try {
    daemon = await createTestHoorseDaemon(config);
    socket = await openSessionSocket(daemon.port);
    socket.send({ type: "register_push_token", token: "ExponentPushToken[restart-device]" });
    socket.send({ type: "ping", requestId: "registered" });
    await socket.reply("pong", "registered");
    const parent = await service.client.session.create({
      title: "Restarted batch",
      location: { directory: service.directory },
    });
    const child = await service.client.session.create({
      parentID: parent.id,
      model: { providerID: "hoorse-test", id: "restart-child" },
    });
    await service.client.session.prompt({
      sessionID: child.id,
      text: "Hold through daemon restart",
    });
    await waitFor(() =>
      expect(model.requests.some((request) => request.model === "restart-child")).toBe(true),
    );
    await finish(parent.id);
    const pendingFile = join(daemon.hoorseHome, "pending-completions.json");
    await waitFor(async () =>
      expect(JSON.parse(await readFile(pendingFile, "utf8"))).toContainEqual(
        expect.objectContaining({ sessionID: parent.id }),
      ),
    );
    expect(pushes).toEqual([]);
    await socket.close();
    socket = undefined;
    await daemon.close();
    daemon = undefined;
    daemon = await createTestHoorseDaemon(config);
    socket = await openSessionSocket(daemon.port);
    socket.send({
      type: "client_heartbeat",
      deviceType: "web",
      appVisible: true,
      lastActivityAt: new Date().toISOString(),
      completionNotifications: true,
    });
    socket.send({ type: "ping", requestId: "present" });
    await socket.reply("pong", "present");
    const messages = socket.messages;
    // The child's result wakes the parent for a report turn, and that new native turn replaces the
    // restored completion. OpenCode's event stream has no resume cursor, so the restarted daemon
    // must be reading it before the child finishes, or it never sees that turn's completion.
    socket.send({
      type: "opencode.events.subscribe.request",
      requestId: "live",
      discovery: false,
      folders: [],
      sessions: [parent.id],
    });
    const live = await socket.reply("opencode.events.subscribe.response", "live");
    if (!live.payload.stream?.cursor)
      await waitFor(
        () =>
          expect(messages).toContainEqual(
            expect.objectContaining({
              type: "opencode.events.gap",
              payload: expect.objectContaining({ reason: "upstream_reconnect" }),
            }),
          ),
        { timeout: 10_000 },
      );
    restartGate.resolve();
    await service.client.experimental.session.wait({ sessionID: child.id });
    await waitFor(
      () =>
        expect(
          messages.filter((message) => message.type === "notifications.completion"),
        ).toHaveLength(1),
      { timeout: 5_000 },
    );
    const completion = messages.find((message) => message.type === "notifications.completion");
    expect(completion).toMatchObject({
      payload: {
        notification: {
          title: "Session completed: Restarted batch",
          data: { sessionID: parent.id },
        },
      },
    });
    expect(pushes).toEqual([]);
    // CompletionDelivery retries a completion every second, so the replaced entry can outlive a 1 s wait
    // even on an idle host (it took 0.8-1.0 s in every run).
    await waitFor(async () => expect(JSON.parse(await readFile(pendingFile, "utf8"))).toEqual([]), {
      timeout: 10_000,
    });
    expect(
      (await service.client.session.context({ sessionID: parent.id })).filter(
        (message) => message.type === "user",
      ),
    ).toHaveLength(1);
    await socket.close();
    socket = undefined;
    await daemon.close();
    daemon = undefined;
    daemon = await createTestHoorseDaemon({ ...config, cleanup: true });
    socket = await openSessionSocket(daemon.port);
    expect(JSON.parse(await readFile(pendingFile, "utf8"))).toEqual([]);
    expect(pushes).toEqual([]);
  } finally {
    restartGate.resolve();
    await socket?.close();
    await daemon?.close();
    await expo.stop(true);
  }
});

/**
 * Forwards a daemon's OpenCode calls to the test service. It can hold `/api/event` before its
 * headers, as a restarted daemon's stream connects only after its first reads, and drop the stream
 * to make the daemon reconnect.
 */
function startEventProxy(target: string) {
  let gate = Promise.withResolvers<void>();
  gate.resolve();
  const streams = new Set<() => void>();
  let connected = 0;
  const server = Bun.serve({
    development: true,
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    async fetch(request) {
      const url = new URL(request.url);
      const stream = url.pathname === "/api/event";
      if (stream) await gate.promise;
      const headers = new Headers(request.headers);
      headers.delete("host");
      let response: Response;
      try {
        response = await fetch(new URL(url.pathname + url.search, target), {
          method: request.method,
          headers,
          body:
            request.method === "GET" || request.method === "HEAD"
              ? undefined
              : await request.arrayBuffer(),
          signal: request.signal,
          redirect: "manual",
        });
      } catch {
        return new Response(null, { status: 502 });
      }
      const forwarded = new Headers(response.headers);
      forwarded.delete("content-encoding");
      forwarded.delete("content-length");
      if (!stream || !response.body)
        return new Response(response.body, { status: response.status, headers: forwarded });
      connected++;
      // Ends the daemon's stream cleanly when dropped, as when OpenCode closes it.
      const reader = response.body.getReader();
      let closed = false;
      let end = () => {};
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          end = () => {
            streams.delete(end);
            if (!closed) controller.close();
            closed = true;
            void reader.cancel().catch(() => {});
          };
          streams.add(end);
        },
        async pull(controller) {
          const chunk = await reader
            .read()
            .catch(() => ({ done: true as const, value: undefined }));
          if (chunk.done) end();
          else if (!closed) controller.enqueue(chunk.value);
        },
        cancel() {
          closed = true;
          streams.delete(end);
          void reader.cancel().catch(() => {});
        },
      });
      return new Response(body, { status: response.status, headers: forwarded });
    },
  });
  return {
    url: `http://127.0.0.1:${server.port}`,
    connected: () => connected,
    hold() {
      gate = Promise.withResolvers<void>();
    },
    release() {
      gate.resolve();
    },
    drop() {
      // Deleting the visited entry does not disturb a Set's iteration.
      for (const end of streams) end();
    },
    async stop() {
      gate.resolve();
      this.drop();
      await server.stop(true);
    },
  };
}

test("a daemon catches up once on what its event stream missed", async () => {
  const pushed: { sessionID: string; title: string }[] = [];
  const expo = Bun.serve({
    development: true,
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const messages: { title: string; data?: { sessionID?: string } }[] = await request.json();
      for (const message of messages)
        if (message.data?.sessionID)
          pushed.push({ sessionID: message.data.sessionID, title: message.title });
      return Response.json({ data: [{ status: "ok", id: "ticket" }] });
    },
  });
  const proxy = startEventProxy(service.url);
  const proxyFile = join(service.root, "catch-up-service.json");
  await writeFile(
    proxyFile,
    JSON.stringify({
      ...JSON.parse(await readFile(serviceFile, "utf8")),
      id: "catch-up",
      url: proxy.url,
    }),
  );
  let caughtUp = 0;
  const config = {
    hoorseHomeRoot: await mkdtemp(join(service.root, "catch-up-daemon-")),
    cleanup: false,
    logger: createLogger(
      { level: "info" },
      {
        write(line: string) {
          if (line.includes('"msg":"Notification catch-up finished"')) caughtUp++;
        },
      },
    ),
    opencodeBridge: { serviceFile: proxyFile, controlFolder: service.directory },
    expoPushBaseUrl: `http://127.0.0.1:${expo.port}`,
  };
  const mine = new Set<string>();
  const session = async (title: string, parentID?: string) => {
    const created = await service.client.session.create({
      title,
      ...(parentID ? { parentID } : { location: { directory: service.directory } }),
      model: { providerID: "hoorse-test", id: "catch-up" },
      permissions: [{ action: "*", resource: "*", effect: "ask" }],
    });
    mine.add(created.id);
    return created.id;
  };
  const ask = (sessionID: string) =>
    service.client.session.form.create({
      sessionID,
      title: "Question",
      metadata: { kind: "question" },
      fields: [{ key: "answer", type: "string", title: "Which one?" }],
    });
  const asked: { sessionID: string; requestID?: string; formID?: string }[] = [];
  // Other cases' sessions share this service; only this case's sessions are counted.
  const notified = () =>
    pushed.filter(({ sessionID }) => mine.has(sessionID)).map((p) => p.sessionID);
  const titles = (sessionID: string) =>
    pushed.filter((p) => p.sessionID === sessionID).map((p) => p.title.split(":")[0]);

  // Every admitted completion was delivered or retired; none waits for a retry.
  const settled = () =>
    waitFor(
      async () =>
        expect(
          JSON.parse(
            await readFile(
              join(config.hoorseHomeRoot, ".hoorse", "pending-completions.json"),
              "utf8",
            ),
          ),
        ).toEqual([]),
      { timeout: 5_000 },
    );
  const start = async () => {
    const started = proxy.connected();
    daemon = await createTestHoorseDaemon(config);
    return started;
  };
  let daemon: Awaited<ReturnType<typeof createTestHoorseDaemon>> | undefined;
  try {
    // Idle for more than a second before the first daemon starts, so a read of the sessions
    // updated since then misses it: only a request asked on it later makes it relevant.
    const idle = await session("Idle before the first daemon");
    const idleSince = Date.now();
    // Finished before this home ever ran a daemon: never caught up.
    const before = await session("Finished before the first daemon");
    await finish(before);
    await Bun.sleep(Math.max(0, idleSince + 1_500 - Date.now()));
    await start();
    const socket = await openSessionSocket(daemon!.port);
    socket.send({ type: "register_push_token", token: "ExponentPushToken[catch-up-device]" });
    socket.send({ type: "ping", requestId: "registered" });
    await socket.reply("pong", "registered");
    await socket.close();
    const live = await session("Seen live before the restart");
    await finish(live);
    await waitFor(() => expect(notified()).toContain(live), { timeout: 5_000 });
    await settled();
    expect(notified()).toEqual([live]);

    await daemon!.close();
    daemon = undefined;
    // Finished while no daemon ran, then while the restarted daemon's stream was held.
    const stopped = await session("Finished while the daemon was stopped");
    await finish(stopped);
    proxy.hold();
    const connections = await start();
    const held = await session("Finished before the stream connected");
    await finish(held);
    // Requests asked while the stream was held: a permission, a question and a subagent's question.
    const asking = await session("Asked permission before the stream connected");
    const permission = await service.client.permission.create({
      sessionID: asking,
      action: "shell",
      resources: ["private command"],
    });
    asked.push({ sessionID: asking, requestID: permission.id });
    const questioning = await session("Asked a question before the stream connected");
    asked.push({ sessionID: questioning, formID: (await ask(questioning)).id });
    const subagent = await session("Subagent question before the stream connected", questioning);
    asked.push({ sessionID: subagent, formID: (await ask(subagent)).id });
    // Asking does not touch the idle session's update time.
    asked.push({ sessionID: idle, formID: (await ask(idle)).id });
    expect(proxy.connected()).toBe(connections);
    proxy.release();
    const missed = [held, stopped, asking, questioning, idle];
    const caughtUpOn = () => ({
      held: titles(held),
      stopped: titles(stopped),
      asking: titles(asking),
      questioning: titles(questioning),
      idle: titles(idle),
      subagent: titles(subagent),
    });
    await waitFor(
      () =>
        expect(caughtUpOn()).toEqual({
          held: ["Session completed"],
          stopped: ["Session completed"],
          asking: ["Permission requested"],
          questioning: ["Needs You"],
          idle: ["Needs You"],
          // The subagent's question goes to its parent agent.
          subagent: [],
        }),
      { timeout: 10_000 },
    );
    await settled();
    expect(notified().slice(1).sort()).toEqual(missed.sort());
    const after = await session("Seen live after the catch-up");
    await finish(after);
    await waitFor(() => expect(notified()).toContain(after), { timeout: 5_000 });
    await settled();

    // An upstream reconnect without a restart catches up again, without repeating anything.
    proxy.hold();
    proxy.drop();
    const reconnecting = proxy.connected();
    const dropped = await session("Finished while the stream reconnected");
    await finish(dropped);
    proxy.release();
    await waitFor(() => expect(proxy.connected()).toBe(reconnecting + 1), { timeout: 5_000 });
    await waitFor(() => expect(notified()).toContain(dropped), { timeout: 5_000 });
    await settled();
    const reconnected = await session("Seen live after the reconnect");
    await finish(reconnected);
    await waitFor(() => expect(notified()).toContain(reconnected), { timeout: 5_000 });
    await settled();

    // A second restart repeats nothing the first daemon observed or caught up on, the requests
    // still pending included. Its catch-up finishes before the last turn is sent.
    await daemon!.close();
    daemon = undefined;
    const caughtUpBefore = caughtUp;
    await start();
    await waitFor(() => expect(caughtUp).toBe(caughtUpBefore + 1), { timeout: 10_000 });
    const last = await session("Seen live after the second restart");
    await finish(last);
    await waitFor(() => expect(notified()).toContain(last), { timeout: 5_000 });
    await settled();
    expect(notified().slice(0, 1)).toEqual([live]);
    expect(notified().slice(1, 6).sort()).toEqual(missed.sort());
    expect(notified().slice(6)).toEqual([after, dropped, reconnected, last]);
  } finally {
    await daemon?.close();
    await proxy.stop();
    await expo.stop(true);
    for (const { sessionID, requestID, formID } of asked) {
      if (requestID)
        await service.client.permission.reply({ sessionID, requestID, decision: "reject" });
      if (formID) await service.client.session.form.cancel({ sessionID, formID });
    }
  }
}, 40_000);

test("daemon bootstrap routes pushes and wire heartbeats suppress an active focused session", async () => {
  const deliveries: unknown[] = [];
  const expo = Bun.serve({
    development: true,
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      deliveries.push(await request.json());
      return Response.json({ data: [{ status: "ok", id: "ticket" }] });
    },
  });
  let daemon: Awaited<ReturnType<typeof createTestHoorseDaemon>> | undefined;
  let socket: Awaited<ReturnType<typeof openSessionSocket>> | undefined;
  try {
    daemon = await createTestHoorseDaemon({
      opencodeBridge: { serviceFile, controlFolder: service.directory },
      expoPushBaseUrl: `http://127.0.0.1:${expo.port}`,
    });
    socket = await openSessionSocket(daemon.port);
    socket.send({ type: "register_push_token", token: "ExponentPushToken[wire-device]" });
    socket.send({ type: "ping", requestId: "registered" });
    await socket.reply("pong", "registered");
    const session = await service.client.session.create({
      title: "Wire session",
      location: { directory: service.directory },
    });
    await finish(session.id);
    await waitFor(() => expect(deliveries).toHaveLength(1));
    expect(deliveries).toEqual([
      [
        {
          to: "ExponentPushToken[wire-device]",
          title: "Session completed: Wire session",
          body: "Session completed.",
          sound: "default",
          priority: "high",
          data: { serverId: daemon.daemon.getServerId(), sessionID: session.id },
        },
      ],
    ]);
    expect(JSON.stringify(deliveries)).not.toMatch(/PUSH_REPLY_SENTINEL|reply-secret/);
    const heartbeat = {
      type: "client_heartbeat" as const,
      deviceType: "mobile" as const,
      focusedSessionID: session.id,
      lastActivityAt: new Date().toISOString(),
      appVisible: true,
    };
    expect(ClientHeartbeatMessageSchema.assert(heartbeat)).toMatchObject({
      focusedSessionID: session.id,
    });
    socket.send(heartbeat);
    socket.send({ type: "ping", requestId: "focused" });
    await socket.reply("pong", "focused");
    await finish(session.id);
    // Shutdown drains the real push consumer before detaching its clients.
    await daemon.daemon.stop();
    expect(deliveries).toHaveLength(1);
  } finally {
    await socket?.close();
    await daemon?.close();
    await expo.stop(true);
  }
}, 30_000);

test("an app's sockets keep their own presence and share a removed token, and a phone that left still gets its push", async () => {
  const deliveries: { to: string; title: string }[][] = [];
  const expo = Bun.serve({
    development: true,
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      deliveries.push(await request.json());
      return Response.json({ data: [{ status: "ok", id: "ticket" }] });
    },
  });
  const daemon = await createTestHoorseDaemon({
    opencodeBridge: { serviceFile, controlFolder: service.directory },
    expoPushBaseUrl: `http://127.0.0.1:${expo.port}`,
  });
  type Socket = Awaited<ReturnType<typeof openSessionSocket>>;
  const sockets: Socket[] = [];
  const open = async (clientId: string) => {
    const socket = await openSessionSocket(daemon.port, clientId);
    sockets.push(socket);
    return socket;
  };
  /** Waits until the daemon has read everything the socket sent. */
  const settle = async (socket: Socket) => {
    const requestId = crypto.randomUUID();
    socket.send({ type: "ping", requestId });
    await socket.reply("pong", requestId);
  };
  const create = (title: string) =>
    service.client.session.create({ title, location: { directory: service.directory } });
  const completions = (socket: Socket) =>
    socket.messages.flatMap((message) =>
      message.type === "notifications.completion" ? [message.payload.notification.title] : [],
    );
  try {
    const open1 = await create("Open chat");
    const other = await create("Other chat");
    const phone = await open("phone");
    phone.send({ type: "register_push_token", token: "ExponentPushToken[phone]" });
    await settle(phone);
    await phone.close();

    const looking = await open("desktop");
    const hidden = await open("desktop");
    const lastActivityAt = new Date().toISOString();
    looking.send({
      type: "client_heartbeat",
      deviceType: "web",
      focusedSessionID: open1.id,
      lastActivityAt,
      appVisible: true,
      completionNotifications: true,
    });
    hidden.send({
      type: "client_heartbeat",
      deviceType: "web",
      lastActivityAt,
      appVisible: false,
      completionNotifications: false,
    });
    await settle(looking);
    await settle(hidden);
    // The chat on screen stays quiet; another one is announced on the socket that asked, and nowhere else.
    await finish(open1.id);
    await finish(other.id);
    await waitFor(() => expect(completions(looking)).toHaveLength(1), { timeout: 10_000 });
    expect(completions(looking)).toEqual(["Session completed: Other chat"]);
    expect(completions(hidden)).toEqual([]);
    expect(deliveries).toEqual([]);

    // The socket that looked at the chat is gone, its app's other one is not: now the phone hears of it.
    await looking.close();
    await finish(open1.id);
    await waitFor(() => expect(deliveries).toHaveLength(1), { timeout: 10_000 });
    expect(deliveries[0]).toMatchObject([
      { to: "ExponentPushToken[phone]", title: "Session completed: Open chat" },
    ]);
    expect(completions(hidden)).toEqual([]);

    // Back in the grace on two sockets: a token one removes, the other's heartbeat doesn't bring back.
    const back = await open("phone");
    const second = await open("phone");
    for (const socket of [back, second]) {
      socket.send({ type: "register_push_token", token: "ExponentPushToken[phone]" });
      await settle(socket);
    }
    const tablet = await open("tablet");
    tablet.send({ type: "register_push_token", token: "ExponentPushToken[tablet]" });
    await settle(tablet);
    back.send({
      type: "push.unregister.request",
      requestId: "remove",
      token: "ExponentPushToken[phone]",
    });
    await back.reply("push.unregister.response", "remove");
    second.send({
      type: "client_heartbeat",
      deviceType: "mobile",
      lastActivityAt,
      appVisible: false,
    });
    await settle(second);
    await finish((await create("Third chat")).id);
    await waitFor(() => expect(deliveries).toHaveLength(2), { timeout: 10_000 });
    expect(deliveries[1]?.map((message) => message.to)).toEqual(["ExponentPushToken[tablet]"]);
  } finally {
    for (const socket of sockets) await socket.close();
    await daemon.close();
    await expo.stop(true);
  }
}, 60_000);

test("closing push aborts a stalled Expo request and skips queued deliveries", async () => {
  const blocked = Promise.withResolvers<Response>();
  let requests = 0;
  const expo = Bun.serve({
    development: true,
    hostname: "127.0.0.1",
    port: 0,
    fetch() {
      requests += 1;
      return requests === 1
        ? blocked.promise
        : Response.json({ data: [{ status: "ok", id: "ticket" }] });
    },
  });
  const notifications = createPushNotifications({
    logger: createLogger({ level: "silent" }),
    filePath: join(await mkdtemp(join(service.root, "push-close-")), "push-tokens.json"),
    opencode: { bridge, serverId: "push-host" },
    expo: { baseUrl: `http://127.0.0.1:${expo.port}` },
  });
  notifications.renew("ExponentPushToken[shutdown-device]");
  consumers.push(notifications);
  const stalled = await service.client.session.create({
    title: "Stalled request",
    location: { directory: service.directory },
    permissions: [{ action: "*", resource: "*", effect: "ask" }],
  });
  const queued = await service.client.session.create({
    title: "Queued request",
    location: { directory: service.directory },
  });
  let permission: { id: string } | undefined;
  try {
    // A completion's send is withdrawn by the next native turn, so a second finish would not queue
    // behind it. A permission's send stays in flight while a later request for input waits.
    permission = await service.client.permission.create({
      sessionID: stalled.id,
      action: "shell",
      resources: ["private command"],
    });
    await waitFor(() => expect(requests).toBe(1), { timeout: 5_000 });
    const before = events.length;
    await service.client.session.form.create({
      sessionID: queued.id,
      title: "Queued question",
      fields: [{ key: "answer", type: "string" }],
    });
    await waitFor(
      () =>
        expect(events.slice(before)).toContainEqual(
          expect.objectContaining({
            type: "form.created",
            data: { form: expect.objectContaining({ sessionID: queued.id }) },
          }),
        ),
      { timeout: 10_000 },
    );
    await Promise.race([
      notifications.close(),
      Bun.sleep(3_000).then(() => {
        throw new Error("Push shutdown did not finish");
      }),
    ]);
    expect(requests).toBe(1);
  } finally {
    blocked.resolve(Response.json({ data: [{ status: "ok", id: "ticket" }] }));
    await notifications.close();
    await expo.stop(true);
    if (permission)
      await service.client.permission.reply({
        sessionID: stalled.id,
        requestID: permission.id,
        decision: "reject",
      });
  }
}, 10_000);

test("a session form pushes and a global form stays quiet", async () => {
  const before = events.length;
  const { notifications, deliveries } = attention();
  const session = await service.client.session.create({
    title: "Question session",
    location: { directory: service.directory },
  });
  const global = await fetch(
    `${service.url}/api/session/global/form?location%5Bdirectory%5D=${encodeURIComponent(service.directory)}`,
    {
      method: "POST",
      headers: {
        authorization: `Basic ${Buffer.from(`opencode:${service.password}`).toString("base64")}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        title: "Private global question",
        fields: [{ key: "answer", type: "string" }],
      }),
    },
  );
  expect(global.status).toBe(200);
  await service.client.session.form.create({
    sessionID: session.id,
    title: "PUSH_QUESTION_SENTINEL",
    fields: [{ key: "answer", type: "string" }],
  });
  await waitFor(
    () =>
      expect(events.slice(before).filter((event) => event.type === "form.created")).toHaveLength(2),
    { timeout: 10_000 },
  );
  await waitFor(() => expect(deliveries).toHaveLength(1));
  await notifications.close();
  expect(deliveries).toEqual([
    {
      title: "Needs You: Question session",
      body: "Question asked.",
      data: { serverId: "push-host", sessionID: session.id },
    },
  ]);
});

const SESSION_TITLES: Record<string, string> = {
  untitled: " ",
  long: "e\u0301".repeat(200),
  titled: "Private session title",
};
const PUSHED_TITLES: Record<string, string> = {
  untitled: "project",
  long: "e\u0301".repeat(159) + "…",
  titled: "Private session title",
};

test.each(
  ["untitled", "long", "titled"].flatMap((titleKind) =>
    ["completion", "failure", "permission", "input"].map((kind) => ({ titleKind, kind })),
  ),
)(
  "$kind push for a $titleKind native session uses the same title and content rules",
  async ({ titleKind, kind }) => {
    const { notifications, deliveries } = attention();
    const session = await service.client.session.create({
      title: SESSION_TITLES[titleKind],
      location: { directory: service.directory },
      ...(kind === "failure" ? { model: { providerID: "hoorse-test", id: "failure" } } : {}),
      permissions: [{ action: "*", resource: "*", effect: "ask" }],
    });
    if (kind === "completion" || kind === "failure")
      await finish(session.id, kind === "failure" ? "failed" : "succeeded");
    else if (kind === "permission")
      await service.client.permission.create({
        sessionID: session.id,
        action: "shell",
        resources: ["private command"],
        metadata: { input: "private tool input" },
      });
    else
      await service.client.session.form.create({
        sessionID: session.id,
        title: "Questions",
        fields: [
          { key: "answer", type: "string", title: "Target", description: "PUSH_QUESTION_SENTINEL" },
        ],
      });
    await waitFor(() => expect(deliveries).toHaveLength(1));
    await notifications.close();
    expect(JSON.stringify(deliveries)).not.toMatch(
      /PUSH_REPLY_SENTINEL|PUSH_QUESTION_SENTINEL|Model rejected request|reply-secret|error-secret|private command|private tool input/,
    );
    const bodies: Record<string, string> = {
      completion: "Session completed.",
      failure: "Encountered an error.",
      permission: "Permission requested: shell",
      input: "Question asked.",
    };
    const titles: Record<string, string> = {
      completion: "Session completed",
      failure: "Session failed",
      permission: "Permission requested",
      input: "Needs You",
    };
    expect(deliveries).toEqual([
      {
        title: `${titles[kind]}: ${PUSHED_TITLES[titleKind]}`,
        body: bodies[kind],
        data: { serverId: "push-host", sessionID: session.id },
      },
    ]);
    expect(Buffer.byteLength(JSON.stringify(deliveries[0]))).toBeLessThan(2_048);
  },
);

test("routed child questions stay quiet while human input and parent escalation push", async () => {
  const { notifications, deliveries } = attention();
  const parent = await service.client.session.create({
    title: "Parent session",
    location: { directory: service.directory },
  });
  const child = await service.client.session.create({
    title: "Child session",
    parentID: parent.id,
    permissions: [{ action: "shell", resource: "*", effect: "ask" }],
  });
  await finish(child.id);
  await notifications.close();
  expect(deliveries).toEqual([]);
  const input = attention();
  const permission = await service.client.permission.create({
    sessionID: child.id,
    action: "shell",
    resources: ["private child command"],
  });
  expect(permission.effect).toBe("ask");
  await waitFor(() => expect(input.deliveries).toHaveLength(1), { timeout: 3_000, interval: 50 });
  await service.client.session.form.create({
    sessionID: child.id,
    title: "Child question",
    metadata: { kind: "question" },
    fields: [{ key: "answer", type: "string" }],
  });
  await waitFor(
    () =>
      expect(events).toContainEqual(
        expect.objectContaining({
          type: "form.created",
          data: { form: expect.objectContaining({ sessionID: child.id }) },
        }),
      ),
    { timeout: 10_000 },
  );
  await service.client.session.form.create({
    sessionID: parent.id,
    title: "Escalation",
    metadata: { kind: "question" },
    fields: [{ key: "answer", type: "string" }],
  });
  // The child's permission already paged under the parent's name; the escalation is the second.
  await waitFor(() => expect(input.deliveries).toHaveLength(2));
  await service.client.session.form.create({
    sessionID: child.id,
    title: "Human only",
    metadata: { kind: "question", humanOnly: true },
    fields: [{ key: "answer", type: "string" }],
  });
  await waitFor(() => expect(input.deliveries).toHaveLength(3));
  await input.notifications.close();
  // A child's permission and human-only form page the user under its root's name, never its own.
  expect(input.deliveries).toEqual([
    {
      title: "Permission requested: Parent session",
      body: "Permission requested: shell",
      data: { serverId: "push-host", sessionID: parent.id },
    },
    {
      title: "Needs You: Parent session",
      body: "Question asked.",
      data: { serverId: "push-host", sessionID: parent.id },
    },
    {
      title: "Needs You: Parent session",
      body: "Question asked.",
      data: { serverId: "push-host", sessionID: parent.id },
    },
  ]);
  await service.client.permission.reply({
    sessionID: child.id,
    requestID: permission.id,
    decision: "reject",
  });
});

test.each([
  {
    name: "background mobile",
    deviceType: "mobile",
    appVisible: false,
    elapsed: 0,
    idle: 0,
    detach: false,
    pushes: 1,
  },
  {
    name: "background desktop",
    deviceType: "web",
    appVisible: false,
    elapsed: 0,
    idle: 0,
    detach: false,
    pushes: 0,
  },
  {
    name: "visible mobile on another session",
    deviceType: "mobile",
    appVisible: true,
    elapsed: 0,
    idle: 0,
    detach: false,
    pushes: 1,
  },
  {
    name: "stale heartbeat",
    deviceType: "web",
    appVisible: true,
    elapsed: 180_000,
    idle: 0,
    detach: false,
    pushes: 1,
  },
  {
    name: "idle desktop",
    deviceType: "web",
    appVisible: true,
    elapsed: 0,
    idle: 180_000,
    detach: false,
    pushes: 1,
  },
  {
    name: "disconnected client",
    deviceType: "web",
    appVisible: true,
    elapsed: 0,
    idle: 0,
    detach: true,
    pushes: 1,
  },
] as const)("$name follows push eligibility", async (scenario) => {
  let now = Date.parse("2026-11-07T01:00:00.000Z");
  const { notifications, deliveries } = attention({ now: () => now });
  const source = {};
  notifications.heartbeat(source, {
    deviceType: scenario.deviceType,
    appVisible: scenario.appVisible,
    focusedSessionID: "another-session",
    lastActivityAt: new Date(now - scenario.idle).toISOString(),
  });
  now += scenario.elapsed;
  if (scenario.detach) notifications.detach(source);
  const session = await service.client.session.create({
    location: { directory: service.directory },
  });
  await finish(session.id);
  if (scenario.pushes) await waitFor(() => expect(deliveries).toHaveLength(scenario.pushes));
  await notifications.close();
  expect(deliveries).toHaveLength(scenario.pushes);
});

test("duplicate events and an unread native prompt stay quiet until session.view", async () => {
  let reads = 0;
  const home = await mkdtemp(join(service.root, "unread-push-"));
  const pendingFile = join(home, "pending-completions.json");
  const session = await service.client.session.create({
    location: { directory: service.directory },
  });
  const { notifications, deliveries } = attention({
    home,
    bridge: {
      call(...args) {
        if (args[1].path === `/api/session/${session.id}`) reads++;
        return bridge.call(...args);
      },
      observeEvents(listener) {
        return bridge.observeEvents((event) => {
          listener(event);
          listener(event);
        });
      },
    },
  });
  await finish(session.id);
  await waitFor(async () => {
    expect(deliveries.map((delivery) => delivery.data?.sessionID)).toEqual([session.id]);
    expect(JSON.parse(await readFile(pendingFile, "utf8"))).toEqual([]);
  });
  const first = (await service.client.session.get({ sessionID: session.id })).time;
  const previousReads = reads;

  // An API prompt does not acknowledge the earlier finish on behalf of a visible client.
  await finish(session.id);
  const second = (await service.client.session.get({ sessionID: session.id })).time;
  expect(second.idle).toBeGreaterThan(first.idle!);
  expect(second.viewed).toBe(first.viewed);
  await waitFor(async () => {
    expect(reads).toBeGreaterThan(previousReads);
    expect(JSON.parse(await readFile(pendingFile, "utf8"))).toEqual([]);
  });
  expect(deliveries).toHaveLength(1);

  await service.client.session.view({ sessionID: session.id, idle: second.idle! });
  expect((await service.client.session.get({ sessionID: session.id })).time.viewed).toBe(
    second.idle,
  );
  await finish(session.id);
  await waitFor(() => expect(deliveries).toHaveLength(2));
  await notifications.close();
  expect(deliveries.map((payload) => payload.data)).toEqual([
    { serverId: "push-host", sessionID: session.id },
    { serverId: "push-host", sessionID: session.id },
  ]);
});
