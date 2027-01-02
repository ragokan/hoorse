import { expect, test } from "bun:test";
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createLogger } from "./logger.js";
import { DaemonClient } from "@hoorse/client/internal/daemon-client";
import { createHoorseDaemon, type HoorseDaemon } from "./bootstrap.js";
import { loadConfig } from "./config.js";
import { createIsolatedService } from "../opencode-service/test-instance.js";
import { resolveDaemonVersion } from "./daemon-version.js";

test("config RPC keeps unapplied startup edits pending across reloads and clears a reversion", async () => {
  const fixture = await createIsolatedService();
  const home = path.join(fixture.root, "hoorse");
  const file = path.join(home, "config.json");
  // The reload below lists a name a proxy could serve; this daemon opts in, as a proxied one would.
  const startup = {
    daemon: { listen: "127.0.0.1:0", allowNetworkWithoutPassword: true },
    opencode: { service: { mode: "external" } },
  };
  let daemon: HoorseDaemon | undefined;
  let client: DaemonClient | undefined;
  try {
    await writeFile(file, JSON.stringify(startup));
    daemon = await createHoorseDaemon(
      loadConfig(home, { env: {} }),
      createLogger({ level: "silent" }),
      {
        opencodeDiscovery: { environment: fixture.environment },
      },
    );
    await daemon.start();
    const target = daemon.getListenTarget();
    if (target?.type !== "tcp") throw new Error("Expected a TCP listener");
    client = new DaemonClient({
      url: `ws://127.0.0.1:${target.port}/ws`,
      clientId: "reload-baseline-test",
      clientType: "cli",
    });
    await client.connect();
    await writeFile(
      file,
      JSON.stringify({
        ...startup,
        daemon: { ...startup.daemon, listen: "localhost:0", hostnames: ["reload-baseline-test"] },
      }),
    );
    for (const appliedPaths of [["daemon.hostnames"], []]) {
      expect(await client.reloadDaemonConfig()).toMatchObject({
        appliedPaths,
        restartRequiredPaths: ["daemon.listen"],
        overrideControlledPaths: [],
      });
      expect(daemon.getListenTarget()).toEqual(target);
      expect((await client.getDaemonStatus()).serverId).toBe(daemon.getServerId());
      expect((await client.getDaemonConfig()).config.hostnames).toEqual(["reload-baseline-test"]);
    }
    await writeFile(file, JSON.stringify(startup));
    expect(await client.reloadDaemonConfig()).toMatchObject({
      appliedPaths: ["daemon.hostnames"],
      restartRequiredPaths: [],
      overrideControlledPaths: [],
    });
    expect(daemon.getListenTarget()).toEqual(target);
  } finally {
    try {
      await client?.close();
    } finally {
      try {
        await daemon?.stop();
      } finally {
        await fixture.close();
      }
    }
  }
}, 30_000);

test("an empty home serves machine RPCs without a configured runtime", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "hoorse-retained-"));
  // The reload below lists a name a proxy could serve; this daemon opts in, as a proxied one would.
  const daemon = await createHoorseDaemon(
    {
      ...loadConfig(home, { env: { HOORSE_LISTEN: "127.0.0.1:0" } }),
      allowNetworkWithoutPassword: true,
    },
    createLogger({ level: "silent" }),
  );
  let client: DaemonClient | undefined;
  try {
    await daemon.start();
    const target = daemon.getListenTarget();
    if (target?.type !== "tcp") throw new Error("Expected a TCP listener");
    const base = `http://127.0.0.1:${target.port}`;
    expect((await fetch(`${base}/api/health`)).status).toBe(200);
    const oldSocket = new WebSocket(base.replace("http:", "ws:") + "/ws");
    const admission = await new Promise<unknown>((resolve, reject) => {
      oldSocket.addEventListener("open", () =>
        oldSocket.send(
          JSON.stringify({
            type: "hello",
            protocolVersion: 1,
            clientId: "old-app",
            clientType: "mobile",
          }),
        ),
      );
      oldSocket.addEventListener("message", (event) => resolve(JSON.parse(String(event.data))));
      oldSocket.addEventListener("error", reject);
    });
    oldSocket.close();
    expect(admission).toEqual({
      type: "hello.rejected",
      reason: "incompatible_protocol",
      version: resolveDaemonVersion(),
      accepts: ["password"],
    });
    client = new DaemonClient({
      url: base.replace("http:", "ws:") + "/ws",
      clientId: "retained-test",
      clientType: "cli",
    });
    await client.connect();
    expect((await client.getDaemonStatus()).serverId).toBe(daemon.getServerId());
    const folder = path.join(home, "files");
    await mkdir(folder);
    await writeFile(path.join(folder, "note.txt"), "original");
    const read = await client.readFile(folder, "note.txt");
    expect(new TextDecoder().decode(read.bytes)).toBe("original");
    const observed = client.observeFile({ cwd: folder, path: "note.txt" });
    expect((await observed.ready).initial.status).toBe("ready");
    await observed.release();
    const token = await client.requestDownloadToken(folder, "note.txt");
    expect(await (await fetch(`${base}/api/files/download?token=${token.token}`)).text()).toBe(
      "original",
    );
    expect((await fetch(`${base}/api/files/download?token=${token.token}`)).status).toBe(403);
    const upload = await client.uploadFile({
      fileName: "upload.txt",
      mimeType: "text/plain",
      bytes: new TextEncoder().encode("uploaded"),
    });
    expect(upload.error).toBeNull();
    expect(upload.file?.size).toBe(8);
    await writeFile(
      path.join(home, "config.json"),
      JSON.stringify({
        version: 1,
        daemon: {
          listen: "127.0.0.1:3737",
          hostnames: ["retained-test"],
          cors: { allowedOrigins: ["https://local-test"] },
        },
      }),
    );
    expect((await client.reloadDaemonConfig()).restartRequiredPaths).toEqual([]);
    expect((await client.getDaemonConfig()).config.hostnames).toEqual(["retained-test"]);
    expect((await client.listDaemonLogs()).daemon.entries).toEqual([]);
    client.registerPushToken("ExponentPushToken[isolated-test]");
    await client.unregisterPushToken("ExponentPushToken[isolated-test]");
  } finally {
    await client?.close();
    await daemon.stop();
    await rm(home, { recursive: true, force: true });
  }
}, 30_000);

// A reload can add a name a tunnel or proxy serves. The running daemon's password and opt-in decide,
// since both change only on restart, and a refused reload applies nothing.
test("config reload refuses hostnames a proxy could serve on a daemon with no password", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "hoorse-reload-refusal-"));
  const file = path.join(home, "config.json");
  const env = { HOORSE_LISTEN: "127.0.0.1:0" };
  const start = async () => {
    const daemon = await createHoorseDaemon(
      loadConfig(home, { env }),
      createLogger({ level: "silent" }),
    );
    await daemon.start();
    const target = daemon.getListenTarget();
    if (target?.type !== "tcp") throw new Error("Expected a TCP listener");
    const client = new DaemonClient({
      url: `ws://127.0.0.1:${target.port}/ws`,
      clientId: "reload-refusal-test",
      clientType: "cli",
    });
    await client.connect();
    return { daemon, client };
  };
  let running: Awaited<ReturnType<typeof start>> | undefined;
  const stop = async () => {
    try {
      await running?.client.close();
    } finally {
      await running?.daemon.stop();
      running = undefined;
    }
  };
  const refusalOf = (call: Promise<unknown>) =>
    call.then(
      () => null,
      (error: unknown) =>
        error instanceof Error && "userMessage" in error && typeof error.userMessage === "string"
          ? error.userMessage
          : String(error),
    );
  const refusedOrigins = { allowedOrigins: ["https://refused.example.test"] };
  try {
    await writeFile(file, JSON.stringify({ version: 1, daemon: { hostnames: ["app.localhost"] } }));
    running = await start();
    const client = running.client;
    const unchanged = async () => {
      const { config } = await client.getDaemonConfig();
      expect(config.hostnames).toEqual(["app.localhost"]);
      expect(config.cors?.allowedOrigins ?? []).toEqual([]);
    };
    for (const [daemon, refusal] of [
      [
        { hostnames: ["app.localhost", "hoorse.example.test"] },
        "Refusing daemon.hostnames hoorse.example.test with no daemon password:",
      ],
      [{ hostnames: true }, "Refusing daemon.hostnames true, which accepts any Host, with no"],
      // An entry no Host can match, in either list, is refused whatever the password.
      [
        { hostnames: ["hoorse.example.test:443"] },
        "Refusing daemon.hostnames entries hoorse.example.test:443.",
      ],
      [
        { hostnames: ["app.localhost"], encryptedHostnames: ["https://hoorse.example.test"] },
        "Refusing daemon.encryptedHostnames entries https://hoorse.example.test.",
      ],
    ] as const) {
      // The CORS origin edited alongside stays out too: a refused reload applies nothing.
      await writeFile(
        file,
        JSON.stringify({ version: 1, daemon: { ...daemon, cors: refusedOrigins } }),
      );
      const message = await refusalOf(client.reloadDaemonConfig());
      expect(message).toStartWith(refusal);
      expect(message).toEndWith("The daemon keeps its current configuration.");
      await unchanged();
    }
    // Loopback names still reload.
    await writeFile(
      file,
      JSON.stringify({ version: 1, daemon: { hostnames: ["127.0.0.2", "other.localhost"] } }),
    );
    expect((await running.client.reloadDaemonConfig()).appliedPaths).toEqual(["daemon.hostnames"]);
    expect((await running.client.getDaemonConfig()).config.hostnames).toEqual([
      "127.0.0.2",
      "other.localhost",
    ]);
    await stop();

    // Started with the opt-in, the daemon takes them: its owner says the proxy authenticates.
    const optedIn = { version: 1, daemon: { allowNetworkWithoutPassword: true } };
    await writeFile(file, JSON.stringify(optedIn));
    running = await start();
    await writeFile(
      file,
      JSON.stringify({
        ...optedIn,
        daemon: { ...optedIn.daemon, hostnames: ["hoorse.example.test"] },
      }),
    );
    expect((await running.client.reloadDaemonConfig()).appliedPaths).toEqual(["daemon.hostnames"]);
    expect((await running.client.getDaemonConfig()).config.hostnames).toEqual([
      "hoorse.example.test",
    ]);
  } finally {
    try {
      await stop();
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  }
}, 30_000);
