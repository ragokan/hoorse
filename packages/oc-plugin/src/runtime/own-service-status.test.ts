import { afterAll, expect, test } from "bun:test";
import { createServer, type Socket } from "node:net";
import { makeClient, NativeNotFoundError, NativeTransportError } from "./own-service";

/** What the server answers for each path: an empty 404 is how it says a route does not exist. */
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(request) {
    const { pathname } = new URL(request.url);
    if (pathname.endsWith("/typed"))
      return Response.json(
        { _tag: "SessionNotFoundError", message: "Session not found: x" },
        { status: 404 },
      );
    if (pathname.endsWith("/untyped-json"))
      return Response.json({ error: "gone" }, { status: 404 });
    if (pathname.endsWith("/broken")) return new Response("boom", { status: 500 });
    if (pathname.endsWith("/defect"))
      return Response.json(
        { _tag: "UnknownError", message: "Storage is full", ref: "err_1234" },
        { status: 500 },
      );
    if (pathname.endsWith("/forbidden")) return new Response("", { status: 403 });
    return new Response(null, { status: 404 });
  },
});
afterAll(() => server.stop(true));
const client = makeClient({ url: `http://127.0.0.1:${server.port}` });
/** Each path is a session id, which the server above answers by its last segment. */
const call = (path: string) =>
  client.session.get({ sessionID: path }).catch((error: unknown) => error);

test("a route the server does not have is a typed not-found, whatever its body", async () => {
  for (const path of ["missing", "untyped-json"]) {
    const error = await call(path);
    expect(error).toBeInstanceOf(NativeNotFoundError);
    // It stays a transport failure for everything that already handles one.
    expect(error).toBeInstanceOf(NativeTransportError);
  }
});

test("a typed native error from an existing route, or any other status, is not a missing route", async () => {
  expect(await call("typed")).toMatchObject({ _tag: "SessionNotFoundError" });
  expect(await call("typed")).not.toBeInstanceOf(NativeNotFoundError);
  for (const path of ["broken", "defect", "forbidden"]) {
    const error = await call(path);
    expect(error).toBeInstanceOf(NativeTransportError);
    expect(error).not.toBeInstanceOf(NativeNotFoundError);
  }
});

test("a native handler defect stays ambiguous without propagating its body", async () => {
  const error = await call("defect");
  expect(error).toBeInstanceOf(NativeTransportError);
  expect(error).toHaveProperty("message", "Native API request failed (500)");
  expect(error).not.toHaveProperty("ref");
});

/** A raw HTTP server; `answer` replies to the nth request on a connection or closes it. */
async function rawServer(answer: (socket: Socket, request: number) => void) {
  let connections = 0;
  const raw = createServer((socket) => {
    connections++;
    let requests = 0;
    socket.on("data", () => answer(socket, requests++));
    socket.on("error", () => {});
  });
  await new Promise<void>((resolve) => raw.listen(0, "127.0.0.1", resolve));
  const address = raw.address();
  if (!address || typeof address === "string") throw new Error("Expected a TCP listener");
  const { port } = address;
  return {
    client: makeClient({ url: `http://127.0.0.1:${port}` }),
    connections: () => connections,
    close: () => raw.close(),
  };
}
const noContent = "HTTP/1.1 204 No Content\r\nConnection: keep-alive\r\n\r\n";
const emptyList =
  "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: keep-alive\r\n\r\n{}";

test("a mutation never rides a pooled connection the server may be closing", async () => {
  // OpenCode closes a connection 6 s after its last response, and under load that close can cross
  // the next request on the pooled connection. This server makes the cross certain: it answers the
  // first request on a connection and closes the connection when another arrives.
  const raw = await rawServer((socket, request) => {
    if (request === 0) socket.write(noContent);
    else socket.destroy();
  });
  try {
    const signal = AbortSignal.timeout(5_000);
    const location = { directory: "/tmp" };
    await raw.client.experimental.session.wait({ sessionID: "ses_x" }, { signal });
    await raw.client.experimental.mcp.connect({ server: "x", location }, { signal });
    await raw.client.session.update({ sessionID: "ses_x", title: "x" }, { signal });
    await raw.client.credential.remove({ credentialID: "cred_x" }, { signal });
    expect(raw.connections()).toBe(4);
  } finally {
    raw.close();
  }
});

test("reads keep their pooled connection", async () => {
  const raw = await rawServer((socket) => socket.write(emptyList));
  try {
    for (let index = 0; index < 3; index++)
      await raw.client.session.list({}, { signal: AbortSignal.timeout(5_000) });
    expect(raw.connections()).toBe(1);
  } finally {
    raw.close();
  }
});
