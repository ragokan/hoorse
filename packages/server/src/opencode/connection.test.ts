import { expect, test } from "bun:test";
import { createServer, type Socket } from "node:net";
import { OpenCodeConnection, type OpenCodeEndpoint } from "./connection.js";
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

test("the next call after a proof settles proves the registration again", async () => {
  const source = provider();
  const connection = new OpenCodeConnection({ endpointProvider: source.read });
  const first = connection.endpoint();
  source.gates[0].resolve(ENDPOINT);
  await first;
  // A registration that changed or went unhealthy between calls is refused by the very next one.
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
