import { once } from "node:events";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "bun:test";
import { WebSocketServer, WebSocket } from "ws";
import { createHostTransportFactory } from "./index.js";
const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).toReversed()) await close();
});
async function endpoint(socketPath?: string) {
  const server = createServer();
  const wss = new WebSocketServer({ server });
  if (socketPath) server.listen(socketPath);
  else server.listen(0, "127.0.0.1");
  await once(server, "listening");
  cleanup.push(async () => {
    for (const socket of wss.clients) socket.terminate();
    await new Promise<void>((resolve) => wss.close(() => server.close(() => resolve())));
  });
  if (socketPath) return { wss, url: `unix://${socketPath}` };
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing port");
  return { wss, url: `127.0.0.1:${address.port}` };
}
test("connector retains per-attempt headers and WebSocket subprotocols", async () => {
  const server = await endpoint();
  const connected = once(server.wss, "connection");
  const transport = createHostTransportFactory(server.url)({
    url: server.url,
    headers: { Authorization: "Bearer example" },
    protocols: ["hoorse-test"],
  });
  cleanup.push(async () => transport.close());
  const [socket, request] = (await connected) as [WebSocket, import("node:http").IncomingMessage];
  expect(request.headers.authorization).toBe("Bearer example");
  expect(socket.protocol).toBe("hoorse-test");
});
test("direct connector preserves 25 MiB binary frames in both directions", async () => {
  const server = await endpoint();
  const connected = once(server.wss, "connection");
  const transport = createHostTransportFactory(server.url)({ url: server.url });
  cleanup.push(async () => transport.close());
  const ready = new Promise<void>((resolve) => transport.onOpen(resolve));
  const received = new Promise<Uint8Array>((resolve, reject) => {
    transport.onMessage((bytes, binary) => {
      if (binary) resolve(bytes as Uint8Array);
    });
    transport.onError(reject);
  });
  const [socket] = (await connected) as [WebSocket];
  await ready;
  const bytes = new Uint8Array(25 * 1024 * 1024).fill(173);
  const echoed = once(socket, "message");
  const sending = transport.send(bytes);
  const [sent, binary] = await echoed;
  expect(binary).toBe(true);
  expect(Buffer.from(sent as Uint8Array).equals(bytes)).toBe(true);
  socket.send(bytes);
  expect(Buffer.from(await received).equals(bytes)).toBe(true);
  await sending;
});

test("the global WebSocket connects to Unix sockets with headers and closes cleanly", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "host-unix-"));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const server = await endpoint(path.join(root, "daemon.sock"));
  const connected = once(server.wss, "connection");
  const transport = createHostTransportFactory(server.url)({
    url: server.url,
    headers: { Authorization: "Bearer unix-example" },
  });
  cleanup.push(async () => transport.close());
  const ready = new Promise<void>((resolve) => transport.onOpen(resolve));
  const [socket, request] = await connected;
  await ready;
  expect(request.headers.authorization).toBe("Bearer unix-example");
  const message = once(socket, "message");
  transport.send("unix-ok");
  const [bytes] = await message;
  expect(bytes.toString()).toBe("unix-ok");
  const closed = new Promise<void>((resolve) => transport.onClose(() => resolve()));
  transport.close();
  await closed;
});

test("a socket the runtime refuses to construct throws out of the factory", () => {
  const server = "127.0.0.1:1";
  // A subprotocol with a space is not a valid token, so the WebSocket constructor throws.
  expect(() =>
    createHostTransportFactory(server)({ url: server, protocols: ["not a token"] }),
  ).toThrow();
});

test("closing the transport reports the socket's own close, with its code", async () => {
  const server = await endpoint();
  const connected = once(server.wss, "connection");
  const transport = createHostTransportFactory(server.url)({ url: server.url });
  cleanup.push(async () => transport.close());
  const ready = new Promise<void>((resolve) => transport.onOpen(resolve));
  await connected;
  await ready;
  const closed = new Promise<{ code?: number }>((resolve) =>
    transport.onClose((event) => resolve(event as { code?: number })),
  );
  transport.close(1000, "done");
  expect((await closed).code).toBe(1000);
});
