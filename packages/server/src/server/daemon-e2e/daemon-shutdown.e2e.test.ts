import { expect, test } from "bun:test";
import { createTestHoorseDaemon } from "../test-utils/hoorse-daemon.js";
import { BunWebSocket } from "../test-utils/bun-websocket.js";
import { resolveDaemonVersion } from "../daemon-version.js";

// Upstream bounds each socket close because Node's ws waits for the peer's close frame. Bun's server
// emits close as soon as it closes a socket, so a peer that stops reading cannot hold shutdown.
// These cases keep it that way: the daemon forces an exit 10 seconds into a shutdown.
const SHUTDOWN_BOUND_MS = 3_000;

async function withPeer(
  run: (socket: BunWebSocket, shutdown: () => Promise<void>) => Promise<void>,
) {
  const daemon = await createTestHoorseDaemon();
  const socket = new BunWebSocket(`ws://127.0.0.1:${daemon.port}/ws`);
  let stopped = false;
  const shutdown = async () => {
    stopped = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("Daemon did not shut down")), SHUTDOWN_BOUND_MS);
    });
    try {
      await Promise.race([daemon.close(), deadline]);
    } finally {
      clearTimeout(timer);
    }
  };
  try {
    await new Promise<void>((resolve, reject) => {
      socket.addEventListener("open", () => resolve(), { once: true });
      socket.addEventListener("error", reject, { once: true });
    });
    await run(socket, shutdown);
  } finally {
    socket.terminate();
    if (!stopped) await daemon.close();
  }
}

async function startSession(socket: BunWebSocket): Promise<void> {
  const serverInfo = new Promise<void>((resolve) => {
    socket.addEventListener("message", (event) => {
      if (String(event.data).includes('"server_info"')) resolve();
    });
  });
  socket.send(
    JSON.stringify({
      type: "hello",
      clientId: "shutdown-peer",
      clientType: "browser",
      protocolVersion: 2,
      appVersion: resolveDaemonVersion(),
    }),
  );
  await serverInfo;
}

test("the daemon shuts down and closes a responsive peer", async () => {
  await withPeer(async (socket, shutdown) => {
    await startSession(socket);
    const closed = new Promise<number>((resolve) =>
      socket.addEventListener("close", (event) => resolve(event.code), { once: true }),
    );
    await shutdown();
    // A clean close frame, not the 1006 a terminated socket reports.
    expect(await closed).toBe(1000);
  });
}, 30_000);

test("the daemon shuts down with a silent session", async () => {
  await withPeer(async (socket, shutdown) => {
    await startSession(socket);
    socket.pause();
    await shutdown();
  });
}, 30_000);

test("the daemon shuts down with a silent peer awaiting hello", async () => {
  await withPeer(async (socket, shutdown) => {
    socket.pause();
    await shutdown();
  });
}, 30_000);
