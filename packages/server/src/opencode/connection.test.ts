import { expect, test } from "bun:test";
import { createServer, type Socket } from "node:net";
import { OpenCodeConnection, type OpenCodeEndpoint } from "./connection.js";
import { waitFor } from "../../../../test-utils/bun.js";
import { TESTED_OPENCODE_VERSION } from "@hoorse/protocol/opencode-version";
import { OpenCodeBridge } from "./index.js";
import { closing } from "../../../../test-utils/closing.js";

const ENDPOINT: OpenCodeEndpoint = { url: "http://127.0.0.1:49999", password: "fixture" };

function provider() {
  const gates: Array<ReturnType<typeof Promise.withResolvers<OpenCodeEndpoint>>> = [];
  return {
    gates,
    read: () => {
      const gate = Promise.withResolvers<OpenCodeEndpoint>();
      gates.push(gate);
      return gate.promise;
    },
  };
}

test("calls that arrive while the registration is being proven share that proof", async () => {
  const source = provider();
  const connection = new OpenCodeConnection({ endpointProvider: source.read });
  // An app opening fires dozens of reads at once; each used to prove the registration itself.
  const calls = Array.from({ length: 25 }, () => connection.endpoint());
  expect(source.gates).toHaveLength(1);
  source.gates[0].resolve(ENDPOINT);
  const endpoints = await Promise.all(calls);
  expect(endpoints.every((endpoint) => endpoint.url === "http://127.0.0.1:49999")).toBe(true);
  expect(source.gates).toHaveLength(1);
});

test("a proof serves every call until the service may have gone", async () => {
  const source = provider();
  const connection = new OpenCodeConnection({ endpointProvider: source.read });
  const first = connection.endpoint();
  source.gates[0].resolve(ENDPOINT);
  await first;
  await connection.endpoint();
  expect(source.gates).toHaveLength(1);
  connection.forget();
  const second = connection.endpoint();
  expect(source.gates).toHaveLength(2);
  source.gates[1].reject(new Error("registration changed"));
  await expect(second).rejects.toMatchObject({
    code: "opencode_unavailable",
    message: "OpenCode is unavailable",
  });
  const third = connection.endpoint();
  expect(source.gates).toHaveLength(3);
  source.gates[2].resolve(ENDPOINT);
  expect((await third).url).toBe("http://127.0.0.1:49999");
});

test("a proof the service may have outlived is not used: its callers wait for the next one", async () => {
  const source = provider();
  const connection = new OpenCodeConnection({ endpointProvider: source.read });
  const waiting = connection.endpoint();
  connection.forget();
  source.gates[0].resolve(ENDPOINT);
  await waitFor(() => expect(source.gates).toHaveLength(2));
  source.gates[1].resolve({ ...ENDPOINT, password: "next" });
  expect(await waiting).toMatchObject({ password: "next" });
});

test("a proof that fails after `forget` overtook it is not its callers' answer", async () => {
  const source = provider();
  const connection = new OpenCodeConnection({ endpointProvider: source.read });
  const waiting = Promise.all([connection.endpoint(), connection.endpoint()]);
  connection.forget();
  const later = connection.endpoint();
  source.gates[0].reject(new Error("the old service went away"));
  source.gates[1].resolve({ ...ENDPOINT, password: "next" });
  for (const endpoint of [...(await waiting), await later])
    expect(endpoint).toMatchObject({ password: "next" });
  expect(source.gates).toHaveLength(2);
});

test.each([
  ["a caller that cancels keeps the proof", "cancel", 1],
  ["a request that times out forgets the proof", "timeout", 2],
] as const)("%s", async (_name, end, expected) => {
  // `/api/event` opens the stream; a call gets its headers and an open body, or nothing at all.
  for (const answers of ["nothing", "headers"]) {
    const arrived = Promise.withResolvers<void>();
    await using server = closing(
      await rawServer((socket, _request, head) => {
        const events = head.startsWith("GET /api/event ");
        if (events || answers === "headers")
          socket.write(
            `HTTP/1.1 200 OK\r\nContent-Length: 999\r\nContent-Type: ${events ? "text/event-stream" : "application/json"}\r\n\r\n`,
          );
        if (events) socket.write('data: {"type":"server.connected","data":{}}\n\n');
        else arrived.resolve();
      }),
    );
    let proofs = 0;
    const instance = { pid: process.pid, version: TESTED_OPENCODE_VERSION };
    await using bridge = closing(
      new OpenCodeBridge({
        endpointProvider: () => {
          proofs++;
          return Promise.resolve({ ...server.endpoint, instance });
        },
      }),
    );
    const { promise: connected, resolve } = Promise.withResolvers<void>();
    bridge.observeEvents(() => resolve());
    await connected;
    const read = (signal: AbortSignal) =>
      bridge.call(
        ["session.read"],
        {
          type: "opencode.call.request",
          requestId: "read",
          method: "GET",
          path: "/api/session/active",
        },
        signal,
      );
    const caller = new AbortController();
    const cut = read(end === "cancel" ? caller.signal : AbortSignal.timeout(200));
    await arrived.promise;
    const before = proofs;
    if (end === "cancel") caller.abort();
    expect((await cut).payload.error).not.toBeNull();
    await read(AbortSignal.timeout(200));
    expect(proofs - before, answers).toBe(expected - 1);
  }
});

test.each(["a refused connection", "a 401"])("%s forgets the proof", async (failure) => {
  await using server = closing(
    await rawServer((socket) => {
      if (failure === "a 401")
        socket.write("HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\n\r\n");
      else socket.destroy();
    }),
  );
  let proofs = 0;
  const connection = new OpenCodeConnection({
    endpointProvider: () => {
      proofs++;
      return Promise.resolve(server.endpoint);
    },
  });
  const endpoint = await connection.endpoint();
  await connection
    .fetch(endpoint, "/api/session", { method: "POST", signal: AbortSignal.timeout(5_000) })
    .catch(() => undefined); // The dropped connection is the case under test.
  expect(proofs).toBe(1);
  await connection.endpoint();
  expect(proofs).toBe(2);
});

test("a reply cut off in its body forgets the proof while the event stream stays open", async () => {
  await using server = closing(
    await rawServer((socket, _request, head) => {
      const events = head.startsWith("GET /api/event ");
      socket.write(
        `HTTP/1.1 200 OK\r\nContent-Length: 999\r\nContent-Type: ${events ? "text/event-stream" : "application/json"}\r\n\r\n`,
      );
      if (events) socket.write('data: {"type":"server.connected","data":{}}\n\n');
      else socket.end("{");
    }),
  );
  let proofs = 0;
  const instance = { pid: process.pid, version: TESTED_OPENCODE_VERSION };
  await using bridge = closing(
    new OpenCodeBridge({
      endpointProvider: () => {
        proofs++;
        return Promise.resolve({ ...server.endpoint, instance });
      },
    }),
  );
  const { promise: connected, resolve } = Promise.withResolvers<void>();
  bridge.observeEvents(() => resolve());
  await connected;
  const read = () =>
    bridge.call(["session.read"], {
      type: "opencode.call.request",
      requestId: "read",
      method: "GET",
      path: "/api/session/active",
    });
  expect((await read()).payload.error).not.toBeNull();
  const before = proofs;
  await read();
  expect(proofs).toBe(before + 1);
});

test("a failed proof refuses every call that shared it", async () => {
  const source = provider();
  const connection = new OpenCodeConnection({ endpointProvider: source.read });
  const calls = Array.from({ length: 5 }, () => connection.endpoint());
  const settled = Promise.allSettled(calls);
  source.gates[0].reject(new Error("unhealthy"));
  const results = await settled;
  expect(results.map((result) => result.status)).toEqual(Array(5).fill("rejected"));
  expect(source.gates).toHaveLength(1);
});

/** A raw HTTP server; `answer` replies to the nth request on a connection or closes it. */
async function rawServer(answer: (socket: Socket, request: number, head: string) => void) {
  let connections = 0;
  const server = createServer((socket) => {
    connections++;
    let requests = 0;
    socket.on("data", (head) => answer(socket, requests++, head.toString()));
    socket.on("error", () => {});
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("rawServer listens on TCP");
  const { port } = address;
  return {
    endpoint: { url: `http://127.0.0.1:${port}`, password: "fixture" } satisfies OpenCodeEndpoint,
    connections: () => connections,
    close: () => server.close(),
  };
}

test("a POST never rides a pooled connection OpenCode may be closing", async () => {
  // OpenCode closes a connection 60 s after its last response; under load that close can cross the
  // next request on the pooled connection. This server makes the cross certain: it answers the
  // first request on a connection and closes the connection when another arrives.
  await using server = closing(
    await rawServer((socket, request) => {
      if (request === 0) socket.write("HTTP/1.1 204 No Content\r\nConnection: keep-alive\r\n\r\n");
      else socket.destroy();
    }),
  );
  const connection = new OpenCodeConnection({ endpoint: server.endpoint });
  for (let index = 0; index < 3; index++) {
    const response = await connection.fetch(server.endpoint, "/api/rpc/opencode-improved/x", {
      method: "POST",
      body: "{}",
      signal: AbortSignal.timeout(5_000),
    });
    expect(response.status).toBe(204);
  }
  expect(server.connections()).toBe(3);
});

test("reads keep their pooled connection", async () => {
  await using server = closing(
    await rawServer((socket) => {
      socket.write("HTTP/1.1 204 No Content\r\nConnection: keep-alive\r\n\r\n");
    }),
  );
  const connection = new OpenCodeConnection({ endpoint: server.endpoint });
  for (let index = 0; index < 3; index++) {
    const response = await connection.fetch(server.endpoint, "/api/session", {
      signal: AbortSignal.timeout(5_000),
    });
    expect(response.status).toBe(204);
  }
  expect(server.connections()).toBe(1);
});

test("every request asks OpenCode for an uncompressed reply, whatever its caller sends", async () => {
  const encodings: unknown[] = [];
  await using server = closing(
    await rawServer((socket, _request, head) => {
      encodings.push(/^accept-encoding: (.*)\r$/im.exec(head)?.[1]);
      socket.write("HTTP/1.1 204 No Content\r\nConnection: keep-alive\r\n\r\n");
    }),
  );
  const connection = new OpenCodeConnection({ endpoint: server.endpoint });
  const signal = AbortSignal.timeout(5_000);
  await connection.fetch(server.endpoint, "/api/session", { signal });
  await connection.fetch(server.endpoint, "/api/fs/read/a", {
    signal,
    headers: { range: "bytes=0-9", "accept-encoding": "gzip" },
  });
  await connection.fetch(server.endpoint, "/api/rpc/x/y", { signal, method: "POST", body: "{}" });
  expect(encodings).toEqual(["identity", "identity", "identity"]);
});
