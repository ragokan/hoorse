import { afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  WSOutboundMessageSchema,
  type DaemonPermission,
  type SessionInboundMessage,
  type SessionOutboundMessage,
} from "@hoorse/protocol/messages";
import type { ConnectedClient } from "@hoorse/protocol/connected-clients";
import { waitFor } from "../../../../../test-utils/bun.js";
import { OWNER_PERMISSIONS } from "../authorization/index.js";
import { createTestHoorseDaemon, type TestHoorseDaemon } from "../test-utils/hoorse-daemon.js";

// bcrypt of "correct-password", as in bootstrap-auth.test.ts.
const PASSWORD = "correct-password";
const PASSWORD_HASH = "$2b$12$OLxyuuP9uLK30Uzc4wQX0O6liuU/Q1t5P2b0Ebf36mULvpVK3DRZW";

const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).toReversed()) await close();
});

async function startDaemon(): Promise<TestHoorseDaemon> {
  const daemon = await createTestHoorseDaemon({
    auth: { password: PASSWORD_HASH },
    sessionReconnectGraceMs: 60_000,
    daemonVersion: "0.8.16",
  });
  cleanup.push(() => daemon.close());
  return daemon;
}

/** An app socket that says hello the way the app does, with its own name for the host. */
async function connect(
  daemon: TestHoorseDaemon,
  hello: {
    clientId: string;
    clientType: "mobile" | "browser" | "cli";
    clientInfo?: Record<string, string>;
    sessionPermissions?: DaemonPermission[];
    check?: boolean;
  },
) {
  const socket = new WebSocket(`ws://127.0.0.1:${daemon.port}/ws`);
  const messages: SessionOutboundMessage[] = [];
  const frames: string[] = [];
  socket.addEventListener("message", (event) => {
    if (typeof event.data !== "string") return;
    frames.push(event.data);
    const frame = WSOutboundMessageSchema.assert(JSON.parse(event.data));
    if (frame.type === "session") messages.push(frame.message);
  });
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve(), { once: true });
    socket.addEventListener("error", reject, { once: true });
  });
  socket.send(
    JSON.stringify({
      type: "hello",
      protocolVersion: 2,
      appVersion: "0.8.16",
      auth: { kind: "password", password: PASSWORD },
      ...hello,
    }),
  );
  const closeSocket = async () => {
    if (socket.readyState === WebSocket.CLOSED) return;
    const closed = new Promise<void>((resolve) =>
      socket.addEventListener("close", () => resolve(), { once: true }),
    );
    socket.close();
    await closed;
  };
  cleanup.push(closeSocket);
  // The first hello on a fresh daemon pays one bcrypt password check; under load that can
  // outlast the 1 s default wait.
  await waitFor(
    () => {
      if (!serverInfo(messages)) throw new Error("Waiting for admission");
    },
    { timeout: 8_000 },
  );
  return {
    messages,
    frames,
    serverInfo: () => serverInfo(messages),
    send(message: SessionInboundMessage) {
      socket.send(JSON.stringify({ type: "session", message }));
    },
    close: closeSocket,
    /** Waits for the reply of `type` to `requestId`. */
    reply: (type: SessionOutboundMessage["type"], requestId: string) =>
      waitFor(
        () => {
          if (!messages.some((message) => isReply(message, type, requestId)))
            throw new Error(`Waiting for ${type}`);
        },
        { timeout: 5_000 },
      ),
  };
}

function serverInfo(messages: SessionOutboundMessage[]) {
  for (const message of messages)
    if (message.type === "status" && message.payload.status === "server_info")
      return message.payload;
  return undefined;
}

function isReply(message: SessionOutboundMessage, type: string, requestId: string): boolean {
  return (
    message.type === type &&
    "payload" in message &&
    "requestId" in message.payload &&
    message.payload.requestId === requestId
  );
}

type Socket = Awaited<ReturnType<typeof connect>>;

async function subscribe(socket: Socket): Promise<ConnectedClient[]> {
  return (await subscribeWithId(socket)).clients;
}

async function subscribeWithId(
  socket: Socket,
): Promise<{ clients: ConnectedClient[]; subscriptionId: string }> {
  const requestId = randomUUID();
  socket.send({ type: "daemon.clients.subscribe.request", requestId });
  let reply: SessionOutboundMessage | undefined;
  await waitFor(
    () => {
      reply = socket.messages.find(
        (message) =>
          (message.type === "daemon.clients.subscribe.response" || message.type === "rpc_error") &&
          message.payload.requestId === requestId,
      );
      if (!reply) throw new Error("Waiting for the clients subscription");
    },
    { timeout: 5_000 },
  );
  if (reply?.type !== "daemon.clients.subscribe.response")
    throw new Error(`The daemon refused the subscription: ${JSON.stringify(reply)}`);
  return reply.payload;
}

function byName(list: ConnectedClient[], name: string): ConnectedClient | undefined {
  return list.find((client) => client.name === name);
}

/** Every list the socket was sent, initial and changed, in order. */
function allLists(socket: Socket): ConnectedClient[][] {
  return socket.messages.flatMap((message) =>
    message.type === "daemon.clients.changed" ||
    message.type === "daemon.clients.subscribe.response"
      ? [message.payload.clients]
      : [],
  );
}

function latestClients(socket: Socket): ConnectedClient[] | undefined {
  for (const message of socket.messages.toReversed()) {
    if (message.type === "daemon.clients.changed") return message.payload.clients;
    if (message.type === "daemon.clients.subscribe.response") return message.payload.clients;
  }
  return undefined;
}

async function waitForClients(
  socket: Socket,
  check: (clients: ConnectedClient[]) => boolean,
): Promise<ConnectedClient[]> {
  let clients: ConnectedClient[] | undefined;
  await waitFor(
    () => {
      clients = latestClients(socket);
      if (!clients || !check(clients))
        throw new Error(`Waiting for clients, have ${JSON.stringify(clients)}`);
    },
    { timeout: 5_000 },
  );
  return clients!;
}

describe("daemon.clients.subscribe", () => {
  test("lists app clients with their permissions and follows them live", async () => {
    const daemon = await startDaemon();
    const owner = await connect(daemon, {
      clientId: "owner-client-id-secret",
      clientType: "mobile",
      clientInfo: { name: "Owner's Mac", platform: "desktop", osVersion: "macOS 26.1" },
    });

    const initial = await subscribe(owner);
    // Older clients sent features.connectedClients here; the app now just subscribes.
    expect(owner.serverInfo()).not.toHaveProperty("features");
    expect(initial).toEqual([
      {
        id: expect.any(String),
        current: true,
        name: "Owner's Mac",
        platform: "desktop",
        osVersion: "macOS 26.1",
        clientType: "mobile",
        appVersion: "0.8.16",
        route: "local",
        encrypted: false,
        permissions: [...OWNER_PERMISSIONS],
        connectedAt: expect.any(Number),
        sockets: 1,
      },
    ]);

    const phone = await connect(daemon, {
      clientId: "phone-client-id-secret",
      clientType: "mobile",
      clientInfo: { name: "Test Phone", platform: "ios", osVersion: "26.1" },
      sessionPermissions: ["daemon.read", "session.read"],
    });
    // A `hoorse` command is listed too: the app folds tools into one row.
    const cli = await connect(daemon, { clientId: "cli-client-id-secret", clientType: "cli" });
    let clients = await waitForClients(owner, (list) => list.length === 3);
    expect(
      clients.map((client) => [client.name, client.clientType, client.current, client.sockets]),
    ).toEqual([
      ["Owner's Mac", "mobile", true, 1],
      ["Test Phone", "mobile", false, 1],
      [null, "cli", false, 1],
    ]);
    expect(clients[1]?.permissions).toEqual(["daemon.read", "session.read"]);
    expect((await subscribe(cli)).map((client) => [client.clientType, client.current])).toEqual([
      ["cli", true],
      ["mobile", false],
      ["mobile", false],
    ]);

    // The daemon holds a dropped connection for its client to come back; the list says so.
    await phone.close();
    clients = await waitForClients(owner, (list) => byName(list, "Test Phone")?.sockets === 0);
    expect(clients.map((client) => client.name)).toEqual(["Owner's Mac", null, "Test Phone"]);

    // No password, client id or address reaches the listing.
    const listing = owner.frames.filter((frame) => frame.includes("daemon.clients")).join("\n");
    for (const secret of [
      PASSWORD,
      PASSWORD_HASH,
      "owner-client-id-secret",
      "phone-client-id-secret",
      "cli-client-id-secret",
      "127.0.0.1",
    ])
      expect(listing).not.toContain(secret);
  });

  test("an app's sockets are one row, which outlives them and carries the latest hello's permissions", async () => {
    const daemon = await startDaemon();
    const owner = await connect(daemon, { clientId: "owner", clientType: "mobile" });
    await subscribe(owner);
    const phone = {
      clientId: "phone",
      clientType: "mobile" as const,
      clientInfo: { name: "Test Phone" },
    };
    const one = await connect(daemon, {
      ...phone,
      sessionPermissions: ["daemon.read", "session.read"],
    });
    const own = byName(await subscribe(one), "Test Phone");
    expect(own).toMatchObject({ current: true, sockets: 1 });

    // A second hello's permissions are the app's, on the socket that was already open too.
    const two = await connect(daemon, { ...phone, sessionPermissions: ["daemon.read"] });
    const row = async (sockets: number) =>
      byName(
        await waitForClients(owner, (list) => byName(list, "Test Phone")?.sockets === sockets),
        "Test Phone",
      );
    expect(await row(2)).toMatchObject({
      id: own?.id,
      connectedAt: own?.connectedAt,
      permissions: ["daemon.read"],
    });
    expect(byName(await subscribe(two), "Test Phone")).toMatchObject({ current: true, sockets: 2 });
    one.send({
      type: "opencode.call.request",
      requestId: "refused",
      method: "GET",
      path: "/api/session",
    });
    await one.reply("opencode.call.response", "refused");
    expect(
      one.messages.findLast((message) => message.type === "opencode.call.response")?.payload.error,
    ).toMatchObject({ code: "permission_denied" });

    await one.close();
    expect(await row(1)).toMatchObject({ id: own?.id });
    await two.close();
    expect(await row(0)).toMatchObject({ id: own?.id, permissions: ["daemon.read"] });
    await connect(daemon, phone);
    expect(await row(1)).toMatchObject({
      id: own?.id,
      connectedAt: own?.connectedAt,
      permissions: [...OWNER_PERMISSIONS],
    });
  });

  test("never lists a check connection, live or held after it closes", async () => {
    const daemon = await startDaemon();
    const owner = await connect(daemon, {
      clientId: randomUUID(),
      clientType: "mobile",
      clientInfo: { name: "Owner's Mac" },
    });
    await subscribe(owner);
    // A backup-address check: a one-off client id, this device's own name, closed once answered.
    const check = await connect(daemon, {
      clientId: randomUUID(),
      clientType: "mobile",
      clientInfo: { name: "Checking Mac" },
      check: true,
    });
    await check.close();
    // A later client proves the lists after the check's hello and close have arrived.
    await connect(daemon, {
      clientId: randomUUID(),
      clientType: "mobile",
      clientInfo: { name: "Phone" },
    });
    await waitForClients(owner, (list) => byName(list, "Phone") !== undefined);
    const named = allLists(owner)
      .flat()
      .map((client) => client.name);
    expect(named).toContain("Owner's Mac");
    expect(named).not.toContain("Checking Mac");
  });

  test("lists a check connection once it sends more than a ping", async () => {
    const daemon = await startDaemon();
    const owner = await connect(daemon, {
      clientId: randomUUID(),
      clientType: "mobile",
      clientInfo: { name: "Owner's Mac" },
    });
    await subscribe(owner);
    const busy = await connect(daemon, {
      clientId: randomUUID(),
      clientType: "mobile",
      clientInfo: { name: "Busy Check" },
      check: true,
    });
    const pingId = randomUUID();
    busy.send({ type: "ping", requestId: pingId, clientSentAt: Date.now() });
    await busy.reply("pong", pingId);
    // A later client proves the lists after the ping have arrived: a ping keeps it hidden.
    await connect(daemon, {
      clientId: randomUUID(),
      clientType: "mobile",
      clientInfo: { name: "Phone" },
    });
    await waitForClients(owner, (list) => byName(list, "Phone") !== undefined);
    expect(
      allLists(owner)
        .flat()
        .map((client) => client.name),
    ).not.toContain("Busy Check");

    // Any other request is work, so the connection is listed like any client from then on.
    busy.send({ type: "daemon.get_status.request", requestId: randomUUID() });
    const clients = await waitForClients(owner, (list) => byName(list, "Busy Check") !== undefined);
    expect(byName(clients, "Busy Check")).toMatchObject({ current: false, sockets: 1 });

    // A heartbeat is work too: with session.read it registers the socket for completion pushes.
    const beating = await connect(daemon, {
      clientId: randomUUID(),
      clientType: "mobile",
      clientInfo: { name: "Beating Check" },
      check: true,
    });
    beating.send({
      type: "client_heartbeat",
      deviceType: "mobile",
      lastActivityAt: new Date().toISOString(),
      appVisible: true,
      completionNotifications: true,
    });
    await waitForClients(owner, (list) => byName(list, "Beating Check") !== undefined);
  });

  test("a repeat subscribe on one socket replaces the earlier one", async () => {
    const daemon = await startDaemon();
    const owner = await connect(daemon, { clientId: randomUUID(), clientType: "mobile" });
    const first = await subscribeWithId(owner);
    const second = await subscribeWithId(owner);
    expect(second.subscriptionId).not.toBe(first.subscriptionId);
    await connect(daemon, {
      clientId: randomUUID(),
      clientType: "mobile",
      clientInfo: { name: "Phone" },
    });
    const changedFor = (subscriptionId: string) =>
      owner.messages.filter(
        (message) =>
          message.type === "daemon.clients.changed" &&
          message.payload.subscriptionId === subscriptionId,
      );
    await waitFor(
      () => {
        if (changedFor(second.subscriptionId).length === 0)
          throw new Error("Waiting for the second subscription's change");
      },
      { timeout: 5_000 },
    );
    // Both would be sent in the same notification, the earlier listener first.
    expect(changedFor(first.subscriptionId)).toEqual([]);
  });

  test("needs daemon.read", async () => {
    const daemon = await startDaemon();
    const narrow = await connect(daemon, {
      clientId: randomUUID(),
      clientType: "mobile",
      sessionPermissions: ["session.read"],
    });
    await expect(subscribe(narrow)).rejects.toThrow(/access_denied/);
  });
});
