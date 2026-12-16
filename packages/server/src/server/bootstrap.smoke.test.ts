import { DaemonClient } from "@hoorse/client/internal/daemon-client";
import os from "node:os";

import { once } from "node:events";
import { spawn } from "node:child_process";
import http from "node:http";
import path from "node:path";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createLogger } from "./logger.js";
import { describe, expect, test, vi } from "bun:test";
import { createHoorseDaemon, type HoorseDaemonConfig } from "./bootstrap.js";
import { parseListenString } from "@hoorse/protocol/listen-address";
import type { HostnamesConfig } from "./hostnames.js";
import { hashDaemonPassword } from "./auth.js";
import { loadConfig, resolveConfigFromPersisted } from "./config.js";
import type { PersistedConfig } from "./persisted-config.js";
import { betaInitialConfig } from "./beta-config.js";
import { daemonLaunchEnvironment } from "./config-environment.js";
import { createTestHoorseDaemon } from "./test-utils/hoorse-daemon.js";

import { waitFor } from "../../../../test-utils/bun.js";
import { createIsolatedService } from "../opencode-service/test-instance.js";
import * as listenerLookup from "../opencode-service/listener.js";

test("external daemon outage milestones inspect only the injected native port", async () => {
  const fixture = await createIsolatedService();
  // No native launch settings or registration: diagnosis must use bootstrap's injected fallback.
  await rm(path.join(fixture.root, "config/opencode/service.json"));
  const lookup = vi.spyOn(listenerLookup, "loopbackListener").mockResolvedValue(undefined);
  const wallTime = Date.now;
  let elapsed = 0;
  const clock = vi.spyOn(Date, "now").mockImplementation(() => wallTime() + elapsed);
  const lines: Array<{ msg: string; port?: number }> = [];
  const logger = createLogger(
    { level: "debug" },
    { write: (line: string) => lines.push(JSON.parse(line)) },
  );
  let daemon: Awaited<ReturnType<typeof createTestHoorseDaemon>> | undefined;
  try {
    daemon = await createTestHoorseDaemon({
      logger,
      opencode: { service: { mode: "external", passwordSource: "native" } },
      opencodeDiscovery: { environment: fixture.environment, port: fixture.port },
    });
    await waitFor(() =>
      expect(lines.some((line) => line.msg === "OpenCode event stream disconnected")).toBe(true),
    );
    elapsed = 61_000;
    await waitFor(() => expect(lookup).toHaveBeenCalled());
    expect(lookup.mock.calls).toEqual([[fixture.port]]);
    expect(lines).toContainEqual(
      expect.objectContaining({
        msg: "OpenCode event stream remains unavailable",
        port: fixture.port,
      }),
    );
  } finally {
    await daemon?.close();
    clock.mockRestore();
    lookup.mockRestore();
    await fixture.close();
  }
});

test("loopback origins stay forbidden without becoming retained warnings", async () => {
  const lines: Array<{ level: number; msg: string }> = [];
  const logger = createLogger(
    { level: "debug" },
    { write: (line: string) => lines.push(JSON.parse(line)) },
  );
  const daemon = await createTestHoorseDaemon({ logger });
  const reject = (origin: string) =>
    fetch(`http://127.0.0.1:${daemon.port}/ws`, {
      headers: {
        Origin: origin,
        Connection: "Upgrade",
        Upgrade: "websocket",
        "Sec-WebSocket-Version": "13",
        "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
      },
    });
  try {
    expect((await reject("http://127.0.0.1:1")).status).toBe(403);
    expect(lines.filter((line) => line.msg === "Rejected connection from origin")).toMatchObject([
      { level: 20 },
    ]);
    expect((await reject("https://unapproved.example.invalid")).status).toBe(403);
    expect(lines.findLast((line) => line.msg === "Rejected connection from origin")?.level).toBe(
      40,
    );
  } finally {
    await daemon.close();
  }
});

test("only localhost, 127.0.0.1 and [::1] stand in for each other as the socket's own origin", async () => {
  const daemon = await createTestHoorseDaemon();
  const url = `ws://127.0.0.1:${daemon.port}/ws`;
  const at = (name: string) => `${name}:${daemon.port}`;
  try {
    // Another page on loopback: a *.localhost name or a sibling 127.x address on the same port.
    const refused = [
      { host: at("localhost"), origin: `http://${at("evil.localhost")}` },
      { host: at("127.0.0.1"), origin: `http://${at("evil.localhost")}` },
      { host: at("[::1]"), origin: `http://${at("evil.localhost")}` },
      { host: at("localhost"), origin: `http://${at("127.0.0.2")}` },
      { host: at("127.0.0.1"), origin: `http://${at("127.0.0.2")}` },
      { host: at("evil.localhost"), origin: `http://${at("localhost")}` },
      { host: at("127.0.0.2"), origin: `http://${at("127.0.0.1")}` },
    ];
    for (const headers of refused) {
      expect({ headers, result: await probeWebSocketConnection(url, headers) }).toEqual({
        headers,
        result: { status: "rejected", statusCode: 403 },
      });
    }

    const admitted = [
      { host: at("localhost"), origin: `http://${at("127.0.0.1")}` },
      { host: at("127.0.0.1"), origin: `http://${at("localhost")}` },
      { host: at("localhost"), origin: `http://${at("[::1]")}` },
      { host: at("[::1]"), origin: `http://${at("127.0.0.1")}` },
      // The exact origin of the Host the page asked for is still its own.
      { host: at("evil.localhost"), origin: `http://${at("evil.localhost")}` },
      { host: at("127.0.0.2"), origin: `http://${at("127.0.0.2")}` },
    ];
    for (const headers of admitted) {
      expect({ headers, result: await probeWebSocketConnection(url, headers) }).toEqual({
        headers,
        result: { status: "connected" },
      });
    }
  } finally {
    await daemon.close();
  }
});

test.each(["3737", "127.0.0.1:3737", "[::1]:3737", "auto:3737"])(
  "test mode refuses the default daemon port before binding %s",
  async (listen) => {
    const home = await mkdtemp(path.join(os.tmpdir(), "hoorse-default-port-guard-"));
    try {
      await expect(
        createHoorseDaemon(
          { hoorseHome: home, listen, corsAllowedOrigins: [], allowNetworkWithoutPassword: true },
          createLogger({ level: "silent" }),
        ),
      ).rejects.toThrow("Refusing to listen on the default daemon port 3737 in a test");
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  },
);

type WebSocketProbeResult =
  | { status: "connected" }
  | { status: "rejected"; statusCode: number | null };

function probeWebSocketConnection(
  url: string,
  headers?: { host?: string; origin?: string },
  socketPath?: string,
): Promise<WebSocketProbeResult> {
  // The browser WebSocket API hides failed upgrade status codes. Probe the real
  // HTTP upgrade to retain the security assertions on host and origin rejection.
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    target.protocol = "http:";
    const request = http.get(target, {
      socketPath,
      headers: {
        Connection: "Upgrade",
        Upgrade: "websocket",
        "Sec-WebSocket-Version": "13",
        "Sec-WebSocket-Key": Buffer.alloc(16, 1).toString("base64"),
        ...(headers?.host ? { Host: headers.host } : {}),
        ...(headers?.origin ? { Origin: headers.origin } : {}),
      },
    });
    request.once("upgrade", (_response, socket) => {
      socket.destroy();
      resolve({ status: "connected" });
    });
    request.once("response", (response) => {
      response.resume();
      resolve({ status: "rejected", statusCode: response.statusCode ?? null });
    });
    request.once("error", reject);
  });
}

describe("hoorse daemon bootstrap", () => {
  test("starts and serves health endpoint", async () => {
    const daemonHandle = await createTestHoorseDaemon();
    try {
      const response = await fetch(`http://127.0.0.1:${daemonHandle.port}/api/health`, {});
      expect(response.ok).toBe(true);
      const payload = await response.json();
      expect(payload.status).toBe("ok");
      expect(typeof payload.timestamp).toBe("string");
      const malformedJson = await fetch(`http://127.0.0.1:${daemonHandle.port}/api/health`, {
        method: "POST",
        headers: { "Content-Type": "Application/JSON" },
        body: "{",
      });
      expect(malformedJson.status).toBe(400);
      expect(await malformedJson.json()).toEqual({ error: "Invalid JSON" });
    } finally {
      await daemonHandle.close();
    }
  });

  test("escaping HTTP errors never return a development stack page", async () => {
    const sensitiveMessage = "sensitive-http-error";
    const root = await mkdtemp(path.join(os.tmpdir(), "hoorse-http-error-"));
    const fixture = path.join(root, "fixture.ts");
    await writeFile(
      fixture,
      `
      import { createLogger } from ${JSON.stringify(new URL("./logger.ts", import.meta.url).href)};
      import { createTestHoorseDaemon } from ${JSON.stringify(new URL("./test-utils/hoorse-daemon.ts", import.meta.url).href)};
      const development = Bun.serve({ hostname: "127.0.0.1", port: 0, development: true,
        fetch() { throw new Error(${JSON.stringify(sensitiveMessage)}); } });
      const logger = createLogger({ level: "warn" }, { write(chunk) {
        if (JSON.parse(chunk).msg === "Rejected connection from origin") throw new Error(${JSON.stringify(sensitiveMessage)});
      } });
      const handle = await createTestHoorseDaemon({ logger });
      process.on("message", async () => { await handle.close(); development.stop(true); process.exit(0); });
      process.send({ developmentPort: development.port, daemonPort: handle.port });
    `,
    );
    const child = spawn(process.execPath, [fixture], {
      env: { ...process.env, HOORSE_HOME: root, NODE_ENV: "development" },
      stdio: ["ignore", "ignore", "pipe", "ipc"],
    });
    let diagnostics = "";
    child.stderr!.on("data", (chunk) => {
      diagnostics = (diagnostics + chunk).slice(-4000);
    });
    const exited = once(child, "exit");
    try {
      const [ports] = (await Promise.race([
        once(child, "message", { signal: AbortSignal.timeout(60_000) }),
        exited.then(() => {
          throw new Error(`HTTP fixture exited: ${diagnostics}`);
        }),
      ])) as [{ developmentPort: number; daemonPort: number }];
      const control = await fetch(`http://127.0.0.1:${ports.developmentPort}`);
      expect(control.status).toBe(500);
      expect(await control.text()).toContain(sensitiveMessage);
      const response = await fetch(`http://127.0.0.1:${ports.daemonPort}/ws`, {
        headers: {
          Connection: "Upgrade",
          Upgrade: "websocket",
          "Sec-WebSocket-Version": "13",
          "Sec-WebSocket-Key": Buffer.alloc(16, 1).toString("base64"),
          Origin: "http://untrusted.invalid",
        },
      });
      expect(response.status).toBe(500);
      expect(await response.text()).toBe("Something went wrong!");
    } finally {
      if (child.connected) child.send({ stop: true });
      await exited;
      await rm(root, { recursive: true, force: true });
    }
  }, 90_000);

  test("has no browser app or history fallback", async () => {
    const daemonHandle = await createTestHoorseDaemon();
    try {
      for (const route of ["/", "/index.html", "/h/test/workspace/test"]) {
        const response = await fetch(`http://127.0.0.1:${daemonHandle.port}${route}`);
        expect(response.status).toBe(404);
        expect(await response.text()).not.toContain("__HOORSE_INITIAL_DAEMON_CONNECTION__");
      }
    } finally {
      await daemonHandle.close();
    }
  });

  describe("browser origins on a daemon booted from its config.json", () => {
    const HOSTED_WEB_ORIGIN = "https://app.example.com";

    async function startDaemonFromHome(
      hoorseHome: string,
    ): Promise<{ port: number; stop: () => Promise<void> }> {
      const config = loadConfig(hoorseHome, { env: {} });
      // Only the port changes: 6868 and 3737 belong to production daemons. The origin list stays as loaded.
      config.listen = "127.0.0.1:0";
      const daemon = await createHoorseDaemon(config, createLogger({ level: "silent" }));
      try {
        await daemon.start();
      } catch (error) {
        await daemon.stop().catch(() => undefined);
        throw error;
      }
      const target = daemon.getListenTarget();
      if (!target || target.type !== "tcp") throw new Error("Expected a TCP listener");
      return {
        port: target.port,
        stop: async () => {
          await daemon.stop().catch(() => undefined);
        },
      };
    }

    async function preflight(port: number, origin: string): Promise<Response> {
      return fetch(`http://127.0.0.1:${port}/api/health`, {
        method: "OPTIONS",
        headers: { Origin: origin, "Access-Control-Request-Method": "GET" },
      });
    }

    test("a fresh home refuses a page at the hosted web app", async () => {
      const home = await mkdtemp(path.join(os.tmpdir(), "hoorse-fresh-home-"));
      const hoorseHome = path.join(home, ".hoorse");
      await mkdir(hoorseHome, { recursive: true });
      const daemon = await startDaemonFromHome(hoorseHome);
      try {
        await expect(
          probeWebSocketConnection(`ws://127.0.0.1:${daemon.port}/ws`, {
            origin: HOSTED_WEB_ORIGIN,
          }),
        ).resolves.toEqual({ status: "rejected", statusCode: 403 });

        const refused = await preflight(daemon.port, HOSTED_WEB_ORIGIN);
        expect(refused.headers.get("access-control-allow-origin")).toBeNull();
        expect(refused.headers.get("access-control-allow-credentials")).toBeNull();

        // The old desktop scheme is not built in either: the native app sends no Origin.
        expect(
          (await preflight(daemon.port, "hoorse://app")).headers.get("access-control-allow-origin"),
        ).toBeNull();
        await expect(
          probeWebSocketConnection(`ws://127.0.0.1:${daemon.port}/ws`, { origin: "hoorse://app" }),
        ).resolves.toEqual({ status: "rejected", statusCode: 403 });
      } finally {
        await daemon.stop();
        await rm(home, { recursive: true, force: true });
      }
    });

    test("an origin written to daemon.cors.allowedOrigins is admitted and the hosted one still is not", async () => {
      const home = await mkdtemp(path.join(os.tmpdir(), "hoorse-configured-origin-home-"));
      const hoorseHome = path.join(home, ".hoorse");
      await mkdir(hoorseHome, { recursive: true });
      const configured = "https://my-own-app.example.test";
      await writeFile(
        path.join(hoorseHome, "config.json"),
        `${JSON.stringify({ version: 1, daemon: { cors: { allowedOrigins: [configured] } } }, null, 2)}\n`,
        "utf-8",
      );
      const daemon = await startDaemonFromHome(hoorseHome);
      try {
        await expect(
          probeWebSocketConnection(`ws://127.0.0.1:${daemon.port}/ws`, { origin: configured }),
        ).resolves.toEqual({ status: "connected" });
        expect(
          (await preflight(daemon.port, configured)).headers.get("access-control-allow-origin"),
        ).toBe(configured);

        await expect(
          probeWebSocketConnection(`ws://127.0.0.1:${daemon.port}/ws`, {
            origin: HOSTED_WEB_ORIGIN,
          }),
        ).resolves.toEqual({ status: "rejected", statusCode: 403 });
        expect(
          (await preflight(daemon.port, HOSTED_WEB_ORIGIN)).headers.get(
            "access-control-allow-origin",
          ),
        ).toBeNull();
      } finally {
        await daemon.stop();
        await rm(home, { recursive: true, force: true });
      }
    });

    // Hoorse Beta copies its config.json from production's (UPDATE.md "Beta on studio"), and
    // never takes production's password: the beta is loopback-only. If a tunnel came across, this
    // daemon would refuse to start: encrypted hostnames need a password even with
    // allowNetworkWithoutPassword. If production's origins came across, pages that production makes
    // log in would control the beta.
    test("a beta config seeded from production's tunnel config starts on loopback with no password", async () => {
      const root = await mkdtemp(path.join(os.tmpdir(), "hoorse-beta-seeded-"));
      const betaHome = path.join(root, ".hoorse-beta");
      const tunnel = "hoorse.example.test";
      const configured = "https://my-own-app.example.test";
      const production = {
        version: 1,
        daemon: {
          listen: "auto:3737",
          hostnames: [tunnel],
          encryptedHostnames: [tunnel],
          allowNetworkWithoutPassword: true,
          cors: { allowedOrigins: [configured] },
          push: { expoAccessToken: "production-push-token" },
        },
        opencode: { service: { mode: "external", passwordSource: "native" } },
      };
      const copied = betaInitialConfig(production);
      expect(copied).toMatchObject({ daemon: { listen: "127.0.0.1:3738" } });
      await mkdir(betaHome, { recursive: true });
      // The same copy on a free port: 3738 may be the installed beta's.
      await writeFile(
        path.join(betaHome, "config.json"),
        JSON.stringify({ ...copied, daemon: { listen: "127.0.0.1:0" } }),
      );
      // hoorse-beta daemon start launches managed: production's settings exported in the shell
      // stay out, as its password does.
      const env = daemonLaunchEnvironment({
        env: {
          HOORSE_ENCRYPTED_HOSTNAMES: tunnel,
          HOORSE_HOSTNAMES: tunnel,
          HOORSE_LISTEN: "auto:3737",
          HOORSE_CORS_ORIGINS: configured,
          HOORSE_PASSWORD: "production-password",
        },
        home: betaHome,
        mode: "managed",
      });
      const config = loadConfig(betaHome, { env });
      const state = path.join(root, "state");
      const daemon = await createHoorseDaemon(config, createLogger({ level: "silent" }), {
        identity: { name: "hoorse-beta", channel: "beta" },
        // External native discovery reads only this empty state root, never a real registration.
        opencodeDiscovery: {
          environment: {
            HOME: root,
            XDG_STATE_HOME: state,
            XDG_CONFIG_HOME: path.join(root, "config"),
            XDG_DATA_HOME: path.join(root, "data"),
            XDG_CACHE_HOME: path.join(root, "cache"),
          },
        },
      });
      try {
        try {
          await daemon.start();
          const target = daemon.getListenTarget();
          if (target?.type !== "tcp") throw new Error("Expected a TCP listener");
          expect(target.host).toBe("127.0.0.1");
          expect(config.auth?.password).toBeUndefined();
          expect(config.allowNetworkWithoutPassword).toBe(false);
          expect(config.encryptedHostnames ?? []).toEqual([]);
          expect(config.corsAllowedOrigins).toEqual([]);
          // The beta app connects with no password and no Origin; a page at production's origin is refused.
          await expect(
            probeWebSocketConnection(`ws://127.0.0.1:${target.port}/ws`),
          ).resolves.toEqual({ status: "connected" });
          await expect(
            probeWebSocketConnection(`ws://127.0.0.1:${target.port}/ws`, { origin: configured }),
          ).resolves.toEqual({ status: "rejected", statusCode: 403 });
        } finally {
          await daemon.stop();
        }
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });
  });

  test("serves bounded Machine snapshots only to a connection with daemon read authority", async () => {
    const fixture = await createTestHoorseDaemon();
    const url = "ws://127.0.0.1:" + fixture.port + "/ws";
    const read = new DaemonClient({
      url,
      clientId: "machine-read",
      clientType: "browser",
      sessionPermissions: ["daemon.read"],
    });
    const denied = new DaemonClient({
      url,
      clientId: "machine-denied",
      clientType: "browser",
      sessionPermissions: ["session.read"],
    });
    try {
      await Promise.all([read.connect(), denied.connect()]);
      await expect(denied.getMachineSnapshot("memory")).rejects.toMatchObject({
        code: "access_denied",
      });
      await expect(denied.getMachineIcon("0".repeat(64))).rejects.toMatchObject({
        code: "access_denied",
      });
      await expect(read.getMachineIcon("0".repeat(64))).resolves.toEqual({
        png: null,
        retryable: true,
      });
      const first = await read.getMachineSnapshot("memory");
      expect(first.kind).toBe("snapshot");
      if (first.kind !== "snapshot") throw new Error("Isolated daemon did not implement Machine");
      if (process.platform !== "darwin") {
        expect(first.snapshot).toBeNull();
        return;
      }
      expect(first.snapshot?.cpu.total).toBeNull();
      expect(first.snapshot?.groups.length).toBeGreaterThan(0);
      expect(first.snapshot?.groups.length).toBeLessThanOrEqual(30);
      expect(first.snapshot?.groups.every((group) => group.processes.length <= 12)).toBe(true);
      expect(first.snapshot?.memory.total).toBe(os.totalmem());
      expect(first.snapshot?.disk.used).toBeGreaterThan(0);
      await Bun.sleep(150);
      const second = await read.getMachineSnapshot("cpu");
      expect(second.kind).toBe("snapshot");
      if (second.kind !== "snapshot" || !second.snapshot)
        throw new Error("Missing second Machine snapshot");
      expect(second.snapshot.cpu.total).toEqual(expect.any(Number));
    } finally {
      await Promise.all([read.close(), denied.close()]);
      await fixture.close();
    }
  });

  // Removed and retired client frames on one live socket. Each is refused or ignored; none stops
  // the daemon or wedges the connection.
  test("answers removed client requests with unknown_schema and keeps the socket and daemon running", async () => {
    interface Frame {
      message?: {
        type?: string;
        payload?: { requestId?: string; status?: string; error?: string };
      };
    }
    const daemonHandle = await createTestHoorseDaemon();
    const ws = new WebSocket(`ws://127.0.0.1:${daemonHandle.port}/ws`);
    const frames: Frame[] = [];
    ws.addEventListener("message", (event) => {
      if (typeof event.data === "string") frames.push(JSON.parse(event.data));
    });
    const send = (message: unknown) => ws.send(JSON.stringify({ type: "session", message }));
    const replyTo = (requestId: string) =>
      frames.find((frame) => frame.message?.payload?.requestId === requestId)?.message;
    const hasStatus = () => frames.some((frame) => frame.message?.type === "status");
    try {
      await new Promise<void>((resolve, reject) => {
        ws.addEventListener("open", () => resolve(), { once: true });
        ws.addEventListener("error", () => reject(new Error("socket error")), { once: true });
      });
      ws.send(
        JSON.stringify({
          type: "hello",
          clientType: "browser",
          clientId: "removed-client-requests",
          protocolVersion: 2,
          appVersion: "0.9.0",
        }),
      );
      await waitFor(() => expect(hasStatus()).toBe(true));

      // Terminal input and resize frames from before terminals were removed take the malformed path.
      for (const opcode of [0x01, 0x02, 0x03, 0x06, 0x07, 0x08])
        ws.send(new Uint8Array([opcode, 0, ...new TextEncoder().encode("ls\n")]));
      send({ type: "get_daemon_config_request", requestId: "after-opcodes" });
      await waitFor(() =>
        expect(replyTo("after-opcodes")).toMatchObject({
          type: "get_daemon_config_response",
          payload: { requestId: "after-opcodes" },
        }),
      );
      expect(ws.readyState).toBe(WebSocket.OPEN);

      // A removed machine request is refused as unknown, and the connection stays open.
      send({ type: "machine.get_metrics.request", requestId: "machine-1" });
      await waitFor(() =>
        expect(replyTo("machine-1")).toMatchObject({
          type: "rpc_error",
          payload: { requestType: "machine.get_metrics.request", code: "unknown_schema" },
        }),
      );
      // The daemon cannot tell which side is older, and here it is the app. The message names the
      // mismatch and leaves the choice of what to update to the reader.
      const refusal = replyTo("machine-1")?.payload as { error?: string };
      expect(refusal.error).toMatch(
        /^Version mismatch: this daemon \(v\d+\.\d+\.\d+\S*\) does not know this request\./,
      );
      expect(refusal.error).not.toContain("try upgrading the daemon");
      send({
        type: "opencode.call.request",
        requestId: "bad-known",
        method: "GET",
        path: "/api/session",
        query: { limit: 10 },
      });
      await waitFor(() =>
        expect(replyTo("bad-known")).toMatchObject({
          payload: { requestType: "opencode.call.request", code: "invalid_message" },
        }),
      );
      expect(ws.readyState).toBe(WebSocket.OPEN);

      // A client from before the shutdown RPC was removed. Nothing stops: the daemon refuses it.
      send({ type: "shutdown_server_request", requestId: "shutdown" });
      await waitFor(() =>
        expect(replyTo("shutdown")).toMatchObject({
          type: "rpc_error",
          payload: { requestType: "shutdown_server_request", code: "unknown_schema" },
        }),
      );
      expect(frames.some((frame) => frame.message?.payload?.status === "shutdown_requested")).toBe(
        false,
      );
      send({ type: "get_daemon_config_request", requestId: "after-shutdown" });
      await waitFor(() =>
        expect(replyTo("after-shutdown")).toMatchObject({
          payload: { requestId: "after-shutdown" },
        }),
      );
      expect(ws.readyState).toBe(WebSocket.OPEN);
    } finally {
      ws.close();
      await daemonHandle.close();
    }
  });

  test("refuses an address another daemon already serves", async () => {
    const occupant = await createTestHoorseDaemon({});
    try {
      await expect(createTestHoorseDaemon({ listenPort: occupant.port })).rejects.toMatchObject({
        code: "EADDRINUSE",
      });
      expect((await fetch(`http://127.0.0.1:${occupant.port}/api/health`)).status).toBe(200);
    } finally {
      await occupant.close();
    }
  });

  test("parses whitespace-padded numeric port strings", () => {
    expect(parseListenString(" 3737 ")).toEqual({
      type: "tcp",
      host: "127.0.0.1",
      port: 3737,
    });
  });

  test("parses IPv6 listen targets correctly", () => {
    expect(parseListenString("[::1]:3737")).toEqual({
      type: "tcp",
      host: "::1",
      port: 3737,
    });
    expect(parseListenString("[::]:3737")).toEqual({
      type: "tcp",
      host: "::",
      port: 3737,
    });
  });

  test("refuses to listen beyond loopback with no password unless config.json opts in", async () => {
    const hoorseHome = await mkdtemp(path.join(os.tmpdir(), "hoorse-unprotected-listen-"));
    // Nothing here starts listening: the refusal comes before any listener exists.
    const create = (listen: string, extra: Partial<HoorseDaemonConfig> = {}) =>
      createHoorseDaemon(
        {
          listen,
          hoorseHome,
          corsAllowedOrigins: [],
          ...extra,
        },
        createLogger({ level: "silent" }),
      );
    try {
      for (const listen of ["0.0.0.0:0", "[::]:0", "192.0.2.10:0", "auto:0"]) {
        await expect(create(listen)).rejects.toThrow(
          `Refusing to listen on ${listen} with no daemon password`,
        );
      }
      const accepted: Array<[string, Partial<HoorseDaemonConfig>]> = [
        ["127.0.0.1:0", {}],
        ["[::1]:0", {}],
        ["0", {}],
        ["LOCALHOST:0", {}],
        [path.join(hoorseHome, "hoorse.sock"), {}],
        ["0.0.0.0:0", { auth: { password: hashDaemonPassword("fake-password") } }],
        ["0.0.0.0:0", { allowNetworkWithoutPassword: true }],
      ];
      for (const [listen, extra] of accepted) {
        await (await create(listen, extra)).stop();
      }
    } finally {
      await rm(hoorseHome, { recursive: true, force: true });
    }
  });

  // A tunnel lets in whoever reaches it, wherever the daemon itself listens. Encrypted hostnames
  // need a password: `allowNetworkWithoutPassword` doesn't cover them.
  test("refuses encrypted hostnames with no password, even with allowNetworkWithoutPassword", async () => {
    const hoorseHome = await mkdtemp(path.join(os.tmpdir(), "hoorse-unprotected-tunnel-"));
    const tunnel = { encryptedHostnames: ["hoorse.example.test"] };
    const create = (listen: string, extra: Partial<HoorseDaemonConfig> = {}) =>
      createHoorseDaemon(
        { listen, hoorseHome, corsAllowedOrigins: [], ...extra },
        createLogger({ level: "silent" }),
      );
    try {
      const refused: Array<[string, Partial<HoorseDaemonConfig>]> = [
        ["127.0.0.1:0", tunnel],
        ["127.0.0.1:0", { ...tunnel, allowNetworkWithoutPassword: true }],
        ["0.0.0.0:0", { ...tunnel, allowNetworkWithoutPassword: true }],
        // The tunnel refusal comes first: the listen refusal would suggest the opt-in.
        ["0.0.0.0:0", tunnel],
        ["auto:0", tunnel],
      ];
      const refusals: unknown[] = [];
      for (const [listen, extra] of refused) {
        refusals.push(
          await create(listen, extra).then(
            async (daemon) => {
              await daemon.stop();
              return null;
            },
            (error: unknown) => error,
          ),
        );
      }
      expect(
        refused.map(([listen, extra], index) => [listen, extra, refusals[index] instanceof Error]),
      ).toEqual(refused.map(([listen, extra]) => [listen, extra, true]));
      // The error names the tunnel and says what to change: a password, or no tunnel.
      for (const refusal of refusals) {
        const message = (refusal as Error).message;
        for (const part of [
          "Refusing daemon.encryptedHostnames with no daemon password: anyone who reaches the tunnel for hoorse.example.test would control the daemon",
          "daemon.allowNetworkWithoutPassword doesn't cover them",
          `Set one with \`hoorse daemon set-password --home ${hoorseHome}\`, or remove them from daemon.encryptedHostnames in ${path.join(hoorseHome, "config.json")}.`,
        ])
          expect(message.includes(part) ? part : message).toBe(part);
      }
      const password = { auth: { password: hashDaemonPassword("fake-password") } };
      const accepted: Array<[string, Partial<HoorseDaemonConfig>]> = [
        // Loopback with no tunnel stays as it was, with or without the LAN opt-in.
        ["127.0.0.1:0", {}],
        ["127.0.0.1:0", { allowNetworkWithoutPassword: true }],
        ["127.0.0.1:0", { ...tunnel, ...password }],
        ["0.0.0.0:0", { ...tunnel, ...password }],
      ];
      for (const [listen, extra] of accepted) {
        await (await create(listen, extra)).stop();
      }
    } finally {
      await rm(hoorseHome, { recursive: true, force: true });
    }
  });

  // A tunnel or reverse proxy in front of a loopback daemon brings in whoever reaches it, as a
  // network listener would. Any Host the daemon accepts beyond loopback names one it could serve.
  test("refuses hostnames a proxy could serve with no password, unless config.json opts in", async () => {
    const hoorseHome = await mkdtemp(path.join(os.tmpdir(), "hoorse-unprotected-hostnames-"));
    const configPath = path.join(hoorseHome, "config.json");
    const create = (hostnames: HostnamesConfig, extra: Partial<HoorseDaemonConfig> = {}) =>
      createHoorseDaemon(
        { listen: "127.0.0.1:0", hoorseHome, corsAllowedOrigins: [], hostnames, ...extra },
        createLogger({ level: "silent" }),
      ).then(
        async (daemon) => {
          await daemon.stop();
          return null;
        },
        (error: unknown) => (error as Error).message,
      );
    try {
      expect(await create(["localhost", "hoorse.example.test", "other.example.test"])).toBe(
        `Refusing daemon.hostnames hoorse.example.test, other.example.test with no daemon password: a tunnel or proxy serving them would make anyone who reaches it the daemon's owner. Set one with \`hoorse daemon set-password --home ${hoorseHome}\`, or set daemon.allowNetworkWithoutPassword to true in ${configPath}, which makes anyone who reaches the proxy the owner unless the proxy authenticates them.`,
      );
      expect(await create(true)).toBe(
        `Refusing daemon.hostnames true, which accepts any Host, with no daemon password: a tunnel or proxy serving them would make anyone who reaches it the daemon's owner. Set one with \`hoorse daemon set-password --home ${hoorseHome}\`, or set daemon.allowNetworkWithoutPassword to true in ${configPath}, which makes anyone who reaches the proxy the owner unless the proxy authenticates them.`,
      );
      // Only loopback names stay local: a suffix pattern, an IP or a name that merely contains
      // "localhost" or "127." can belong to a proxy.
      const proxied: HostnamesConfig[] = [
        [".example.test"],
        [".127.0.0.1"],
        ["xn--bcher-kva.example"],
        ["localhost.example.test"],
        ["127.0.0.1.example.test"],
      ];
      const refusals = await Promise.all(proxied.map((hostnames) => create(hostnames)));
      expect(refusals.map((message) => message?.split(" with no daemon password:")[0])).toEqual(
        proxied.map((hostnames) => `Refusing daemon.hostnames ${(hostnames as string[])[0]}`),
      );
      // The listen refusal comes first, as it did before hostnames were checked.
      expect(await create(["hoorse.example.test"], { listen: "0.0.0.0:0" })).toStartWith(
        "Refusing to listen on 0.0.0.0:0 with no daemon password:",
      );
      const password = { auth: { password: hashDaemonPassword("fake-password") } };
      const optIn = { allowNetworkWithoutPassword: true };
      const accepted: Array<[HostnamesConfig, Partial<HoorseDaemonConfig>]> = [
        [undefined, {}],
        [[], {}],
        [
          [
            "localhost",
            "LOCALHOST.",
            "app.localhost",
            ".localhost",
            "127.0.0.1",
            "127.9.0.1",
            "::1",
          ],
          {},
        ],
        // Every IP address is accepted with no entry, so listing one serves no proxy.
        [["192.0.2.10", "0.0.0.0", "2001:db8::1"], {}],
        [true, optIn],
        [["hoorse.example.test"], optIn],
        [true, password],
        [["hoorse.example.test"], password],
      ];
      for (const [hostnames, extra] of accepted) {
        expect([hostnames, extra, await create(hostnames, extra)]).toEqual([
          hostnames,
          extra,
          null,
        ]);
      }
    } finally {
      await rm(hoorseHome, { recursive: true, force: true });
    }
  });

  // The configs as a daemon reads them: config.json, then the environment over it. studio lists its
  // tunnel name in config.json and takes its password only from the launchd plist's environment.
  test("refuses tunnel configs from config.json or the environment, and starts studio's shape", async () => {
    const hoorseHome = await mkdtemp(path.join(os.tmpdir(), "hoorse-tunnel-shapes-"));
    const name = "hoorse.example.test";
    const boot = (persisted: object, env: NodeJS.ProcessEnv) =>
      createHoorseDaemon(
        resolveConfigFromPersisted(hoorseHome, persisted as PersistedConfig, { env }),
        createLogger({ level: "silent" }),
      );
    try {
      for (const [persisted, env] of [
        [
          {
            version: 1,
            daemon: {
              listen: "127.0.0.1:0",
              encryptedHostnames: [name],
              allowNetworkWithoutPassword: true,
            },
          },
          {},
        ],
        [
          { version: 1, daemon: { listen: "127.0.0.1:0", allowNetworkWithoutPassword: true } },
          { HOORSE_ENCRYPTED_HOSTNAMES: name },
        ],
      ] as const) {
        await expect(boot(persisted, env)).rejects.toThrow(
          "Refusing daemon.encryptedHostnames with no daemon password:",
        );
      }
      await expect(
        boot({ version: 1, daemon: { listen: "127.0.0.1:0" } }, { HOORSE_HOSTNAMES: name }),
      ).rejects.toThrow(`Refusing daemon.hostnames ${name} with no daemon password:`);
      const studio = {
        version: 1,
        daemon: { listen: "auto:0", hostnames: [name], encryptedHostnames: [name] },
      };
      await (await boot(studio, { HOORSE_PASSWORD: "from-the-launchd-plist" })).stop();
    } finally {
      await rm(hoorseHome, { recursive: true, force: true });
    }
  });

  // A tunnel entry with a port or scheme can match no Host, so the encrypted-only route it asks for
  // would never apply. Refusing it whole keeps such a tunnel from being served plain.
  test("refuses an entry no Host can match from config.json or the environment, password or not", async () => {
    const hoorseHome = await mkdtemp(path.join(os.tmpdir(), "hoorse-invalid-entries-"));
    const open = {
      auth: { password: hashDaemonPassword("fake-password") },
      allowNetworkWithoutPassword: true,
    };
    const start = async (daemon: object, env: NodeJS.ProcessEnv = {}) => {
      await writeFile(
        path.join(hoorseHome, "config.json"),
        JSON.stringify({ version: 1, daemon: { listen: "127.0.0.1:0", ...daemon } }),
      );
      try {
        await (
          await createHoorseDaemon(
            loadConfig(hoorseHome, { env }),
            createLogger({ level: "silent" }),
          )
        ).stop();
        return null;
      } catch (error) {
        return (error as Error).message.split(". ")[0];
      }
    };
    try {
      for (const daemon of [{}, open]) {
        const hostnames = ["hoorse.example.test"];
        expect(
          await start({ ...daemon, hostnames, encryptedHostnames: [`${hostnames[0]}:443`] }),
        ).toBe("Refusing daemon.encryptedHostnames entries hoorse.example.test:443");
        expect(
          await start({
            ...daemon,
            hostnames: [...hostnames, "*.example.test", "bücher.example", "[2001:db8::1]"],
          }),
        ).toBe("Refusing daemon.hostnames entries *.example.test, bücher.example, [2001:db8::1]");
      }
      expect(await start(open, { HOORSE_ENCRYPTED_HOSTNAMES: "hoorse.example.test:443" })).toBe(
        "Refusing daemon.encryptedHostnames entries hoorse.example.test:443",
      );
      expect(await start(open, { HOORSE_HOSTNAMES: "a.example.test,https://b.example.test" })).toBe(
        "Refusing daemon.hostnames entries https://b.example.test",
      );
      expect(await start(open, { HOORSE_LISTEN: "bücher.local:0" })).toStartWith(
        "Refusing daemon.listen bücher.local:0:",
      );
    } finally {
      await rm(hoorseHome, { recursive: true, force: true });
    }
  });

  test("starts on a unix socket listener", async () => {
    const hoorseHomeRoot = await mkdtemp(path.join(os.tmpdir(), "hoorse-socket-listen-"));
    const hoorseHome = path.join(hoorseHomeRoot, ".hoorse");
    const socketPath = path.join(hoorseHomeRoot, "run", "hoorse.sock");
    await mkdir(path.dirname(socketPath), { recursive: true });
    await mkdir(hoorseHome, { recursive: true });
    const logger = createLogger({ level: "silent" });

    const config: HoorseDaemonConfig = {
      listen: socketPath,
      hoorseHome,
      corsAllowedOrigins: [],
    };

    const daemon = await createHoorseDaemon(config, logger);

    try {
      await daemon.start();
      expect(daemon.getListenTarget()).toEqual({ type: "socket", path: socketPath });
      const response = await fetch("http://localhost/api/health", { unix: socketPath });
      expect(response.status).toBe(200);
      expect(await probeWebSocketConnection("ws://localhost/ws", undefined, socketPath)).toEqual({
        status: "connected",
      });
    } finally {
      await daemon.stop().catch(() => undefined);
      await rm(hoorseHomeRoot, { recursive: true, force: true });
    }
  });
});
