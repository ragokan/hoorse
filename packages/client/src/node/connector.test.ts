import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "bun:test";
import { createHostTransportFactory } from "./index.js";

const cleanup: (() => Promise<unknown> | unknown)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).toReversed()) await close();
});

async function endpoint(socketPath?: string) {
  const requests: Request[] = [];
  let resolveOpened: (socket: Bun.ServerWebSocket<undefined>) => void = () => {};
  const opened = new Promise<Bun.ServerWebSocket<undefined>>((resolve) => {
    resolveOpened = resolve;
  });
  const server = Bun.serve({
    ...(socketPath ? { unix: socketPath } : { hostname: "127.0.0.1", port: 0 }),
    fetch(request, srv) {
      requests.push(request);
      if (srv.upgrade(request)) return;
      return new Response("WebSocket upgrade failed", { status: 400 });
    },
    websocket: {
      maxPayloadLength: 64 * 1024 * 1024,
      backpressureLimit: 64 * 1024 * 1024,
      open(socket) {
        resolveOpened(socket);
      },
      message(socket, message) {
        socket.send(message);
      },
    },
  });
  cleanup.push(() => server.stop(true));
  if (socketPath) return { opened, requests, url: `unix://${socketPath}` };
  return { opened, requests, url: `127.0.0.1:${server.port}` };
}

test("connector retains per-attempt headers and WebSocket subprotocols", async () => {
  const server = await endpoint();
  const transport = createHostTransportFactory(server.url)({
    url: server.url,
    headers: { Authorization: "Bearer example" },
    protocols: ["hoorse-test"],
  });
  cleanup.push(async () => transport.close());
  await server.opened;
  expect(server.requests[0]?.headers.get("authorization")).toBe("Bearer example");
  expect(server.requests[0]?.headers.get("sec-websocket-protocol")).toBe("hoorse-test");
});

test("direct connector preserves 25 MiB binary frames in both directions", async () => {
  const server = await endpoint();
  const transport = createHostTransportFactory(server.url)({ url: server.url });
  cleanup.push(async () => transport.close());
  const ready = new Promise<void>((resolve) => transport.onOpen(resolve));
  const received = new Promise<Uint8Array>((resolve, reject) => {
    transport.onMessage((bytes, binary) => {
      if (binary) resolve(bytes as Uint8Array);
    });
    transport.onError(reject);
  });
  await server.opened;
  await ready;
  const bytes = new Uint8Array(25 * 1024 * 1024).fill(173);
  const sending = transport.send(bytes);
  const echoed = await received;
  expect(Buffer.from(echoed).equals(bytes)).toBe(true);
  await sending;
});

test("the global WebSocket connects to Unix sockets with headers and closes cleanly", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "host-unix-"));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const server = await endpoint(path.join(root, "daemon.sock"));
  const transport = createHostTransportFactory(server.url)({
    url: server.url,
    headers: { Authorization: "Bearer unix-example" },
  });
  cleanup.push(async () => transport.close());
  const ready = new Promise<void>((resolve) => transport.onOpen(resolve));
  await server.opened;
  await ready;
  expect(server.requests[0]?.headers.get("authorization")).toBe("Bearer unix-example");
  const message = new Promise<unknown>((resolve) => transport.onMessage((bytes) => resolve(bytes)));
  transport.send("unix-ok");
  expect(String(await message)).toBe("unix-ok");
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
  const transport = createHostTransportFactory(server.url)({ url: server.url });
  cleanup.push(async () => transport.close());
  const ready = new Promise<void>((resolve) => transport.onOpen(resolve));
  await server.opened;
  await ready;
  const closed = new Promise<{ code?: number }>((resolve) =>
    transport.onClose((event) => resolve(event as { code?: number })),
  );
  transport.close(1000, "done");
  expect((await closed).code).toBe(1000);
});
