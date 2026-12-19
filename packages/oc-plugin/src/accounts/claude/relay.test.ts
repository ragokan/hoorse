import { afterEach, expect, test } from "bun:test";
import { gzipSync } from "node:zlib";
import { fakePool } from "cc-proxy/testing";
import { shutdownPluginService } from "../../runtime/service";
import { ensureRelay, stopRelay } from "./relay";

const MB = 1024 * 1024;
const encoder = new TextEncoder();
const refusal = (
  status: number,
  type: string,
  message: string,
  headers: Record<string, string> = {},
) => Response.json({ type: "error", error: { type, message } }, { status, headers });

/** The pool host's answers that Claude and the plugin act on, as cc-proxy sends them. */
const answers: Record<string, () => Response> = {
  // 0a37b47: a verified "extra usage on" is refused and never moved.
  "extra-usage-on": () =>
    refusal(403, "permission_error", "cc-proxy: extra usage is enabled for the selected account"),
  // 7b3a2e0 and 0a37b47: no account can be vouched for; the soonest retry is a floor.
  "unverified-429": () =>
    refusal(
      429,
      "rate_limit_error",
      "cc-proxy: extra usage policy is not yet verified; retry before remote inference",
      { "retry-after": "30" },
    ),
  "unverified-503": () =>
    refusal(
      503,
      "api_error",
      "cc-proxy: extra usage policy is not yet verified; retry before remote inference",
      { "retry-after": "1" },
    ),
  spent: () =>
    refusal(
      429,
      "rate_limit_error",
      "cc-proxy: all accounts are spent until 2026-12-08T12:00:00.000Z",
      {
        "retry-after": "3600",
        "x-cc-spent-until": "2026-12-08T12:00:00.000Z",
        "anthropic-ratelimit-unified-overage-disabled-reason": "cc_proxy_pool_exhausted",
        "x-should-retry": "false",
      },
    ),
  unauthorized: () => refusal(401, "authentication_error", "cc-proxy: remote key required"),
  gzip: () =>
    new Response(new Uint8Array(gzipSync(JSON.stringify({ id: "msg_gzip", content: [] }))), {
      headers: {
        "content-type": "application/json",
        "content-encoding": "gzip",
        "request-id": "req_gzip",
      },
    }),
  ok: () =>
    Response.json(
      { id: "msg_ok" },
      { headers: { "request-id": "req_ok", "anthropic-ratelimit-unified-status": "allowed" } },
    ),
};

function poolHost() {
  const received: { path: string; headers: Record<string, string>; body: string }[] = [];
  let next = Promise.withResolvers<void>();
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    async fetch(request) {
      const url = new URL(request.url);
      received.push({
        path: url.pathname + url.search,
        headers: Object.fromEntries(request.headers),
        body: await request.text(),
      });
      const scenario = request.headers.get("x-scenario") ?? "ok";
      if (scenario !== "stream") return answers[scenario]();
      const gate = next.promise;
      const body = new ReadableStream<Uint8Array>({
        async start(controller) {
          controller.enqueue(
            encoder.encode('event: message_start\ndata: {"type":"message_start"}\n\n'),
          );
          await gate;
          controller.enqueue(
            encoder.encode('event: message_stop\ndata: {"type":"message_stop"}\n\n'),
          );
          controller.close();
        },
      });
      return new Response(body, {
        headers: { "content-type": "text/event-stream", "request-id": "req_stream" },
      });
    },
  });
  return {
    url: server.url.origin,
    received,
    release() {
      next.resolve();
      next = Promise.withResolvers<void>();
    },
    stop: () => server.stop(true),
  };
}

/** A request as Claude Code sends it on a remote pool client. */
function claude(scenario: string, body: unknown = { model: "claude", messages: [] }) {
  return {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer cc-proxy-remote-pool",
      "anthropic-beta": "oauth-2025-04-20",
      "anthropic-version": "2023-06-01",
      "user-agent": "claude-cli/2.1.339",
      "x-cc-remote-key": "pool-key",
      "x-cc-session-id": "ses_remote",
      "x-scenario": scenario,
    },
    body: JSON.stringify(body),
    decompress: false,
  } satisfies BunFetchRequestInit;
}

async function snapshot(response: Response) {
  const headers = Object.fromEntries(response.headers);
  delete headers.date;
  return {
    status: response.status,
    headers,
    body: Buffer.from(await response.arrayBuffer()).toString("base64"),
  };
}

afterEach(stopRelay);

test("the relay passes requests and the pool host's answers through unchanged", async () => {
  const pool = poolHost();
  try {
    const relay = ensureRelay(pool.url)!;
    expect(relay).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    for (const scenario of Object.keys(answers)) {
      const direct = await snapshot(
        await fetch(pool.url + "/v1/messages?beta=true", claude(scenario)),
      );
      const relayed = await snapshot(
        await fetch(relay + "/v1/messages?beta=true", claude(scenario)),
      );
      expect({ scenario, ...relayed }).toEqual({ scenario, ...direct });
      const [sent, forwarded] = pool.received.slice(-2).map((entry) => {
        const { host: _host, ...headers } = entry.headers;
        return { path: entry.path, body: entry.body, headers };
      });
      expect(forwarded).toEqual(sent);
    }
    const status = await fetch(relay + "/cc/v1/status", {
      headers: { "x-cc-remote-key": "pool-key" },
    });
    expect(status.status).toBe(200);
    expect(pool.received.at(-1)!.path).toBe("/cc/v1/status");
  } finally {
    await pool.stop();
  }
});

test("a streamed answer reaches Claude as the pool host sends it", async () => {
  const pool = poolHost();
  try {
    const relay = ensureRelay(pool.url)!;
    const response = await fetch(relay + "/v1/messages", claude("stream"));
    expect(response.headers.get("content-type")).toBe("text/event-stream");
    const reader = response.body!.getReader();
    // The first event arrives while the pool host still holds the rest.
    expect(new TextDecoder().decode((await reader.read()).value)).toContain("message_start");
    pool.release();
    let rest = "";
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read())
      rest += new TextDecoder().decode(chunk.value);
    expect(rest).toContain("message_stop");
  } finally {
    await pool.stop();
  }
});

test("a request over the image budget leaves the host with its oldest images as notes", async () => {
  const pool = poolHost();
  try {
    const relay = ensureRelay(pool.url)!;
    const image = {
      type: "image",
      source: { type: "base64", media_type: "image/png", data: "A".repeat(3 * MB) },
    };
    const messages: unknown[] = [{ role: "user", content: [{ type: "text", text: "Look" }] }];
    for (const id of ["a", "b", "c", "d"])
      messages.push(
        {
          role: "assistant",
          content: [{ type: "tool_use", id, name: "mcp__opencode__shot", input: {} }],
        },
        { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: [image] }] },
      );
    const response = await fetch(
      relay + "/v1/messages?beta=true",
      claude("ok", { model: "claude", messages }),
    );
    expect(response.status).toBe(200);
    const sent = pool.received.at(-1)!;
    expect(sent.body.match(/screenshot removed to keep the request small: shot;/g)).toHaveLength(2);
    expect(sent.body.length).toBeLessThan(8 * MB);
    expect(sent.headers["x-cc-remote-key"]).toBe("pool-key");
  } finally {
    await pool.stop();
  }
});

test("the pool host this plugin runs in process takes an upload past 16 MiB", async () => {
  // The relay holds a request to about 8 MiB of images, but a client without it, or an old one,
  // uploads its whole history to the pool host, whose startApp runs from the pinned cc-proxy.
  const pool = fakePool({ accounts: 1 });
  try {
    const listener = await pool.client({ maxConcurrent: 1, requestsPerMinute: 1200 });
    const body = JSON.stringify({
      ...JSON.parse(pool.body()),
      messages: [{ role: "user", content: [{ type: "text", text: "x".repeat(24 * MB) }] }],
    });
    const response = await fetch(listener.url + "/v1/messages?beta=true", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer cc-proxy-remote-pool",
        "x-cc-remote-key": listener.key,
        "x-cc-session-id": "ses_remote",
      },
      body,
    });
    expect(response.status).toBe(200);
    await response.arrayBuffer();
  } finally {
    await pool.cleanup();
  }
}, 30_000);

test("through the relay, cc-proxy's real client listener admits only the pool key", async () => {
  const pool = fakePool({ accounts: 1 });
  try {
    const listener = await pool.client({ maxConcurrent: 4, requestsPerMinute: 1200 });
    const relay = ensureRelay(listener.url)!;
    const send = (base: string, key: string) =>
      fetch(base + "/v1/messages?beta=true", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer cc-proxy-remote-pool",
          "x-cc-remote-key": key,
          "x-cc-session-id": "ses_remote",
        },
        body: pool.body(),
      });
    for (const key of [listener.key, "wrong"]) {
      const direct = await snapshot(await send(listener.url, key));
      const relayed = await snapshot(await send(relay, key));
      expect(relayed.status).toBe(key === "wrong" ? 401 : 200);
      expect(relayed.status).toBe(direct.status);
      if (key === "wrong") expect(relayed.body).toBe(direct.body);
    }
  } finally {
    await pool.cleanup();
  }
});

test("a relay that cannot start leaves launches on the pool host and warns once", async () => {
  const warnings: unknown[] = [];
  const failing = {
    serve: () => {
      throw new Error("listen EADDRINUSE");
    },
    warn: (entry: Record<string, unknown>) => warnings.push(entry),
  };
  expect(ensureRelay("http://100.64.0.10:7476", failing)).toBeUndefined();
  expect(ensureRelay("http://100.64.0.10:7476", failing)).toBeUndefined();
  expect(warnings).toEqual([
    expect.objectContaining({ code: "cc-proxy.relay_unavailable", reason: "listen EADDRINUSE" }),
  ]);
  // A later start that works serves the process from then on.
  const pool = poolHost();
  try {
    const relay = ensureRelay(pool.url);
    expect(ensureRelay(pool.url)).toBe(relay);
  } finally {
    await pool.stop();
  }
});

test("a relay drops a connection that has been silent for minutes, not never", async () => {
  let seen: { idleTimeout?: number } | undefined;
  const relay = ensureRelay("http://127.0.0.1:1", {
    serve: (options) => {
      seen = options;
      return Bun.serve(options);
    },
  });
  expect(relay).toBeDefined();
  // Bun counts seconds, up to 255; a stalled upload or a dead stream cannot hold a socket forever.
  expect(seen?.idleTimeout).toBeGreaterThanOrEqual(120);
  expect(seen?.idleTimeout).toBeLessThanOrEqual(255);
});

test("a relay that stops mid-answer cuts the stream and refuses the next request", async () => {
  const pool = poolHost();
  try {
    const relay = ensureRelay(pool.url)!;
    const response = await fetch(relay + "/v1/messages", claude("stream"));
    const reader = response.body!.getReader();
    await reader.read();
    await stopRelay();
    pool.release();
    const cut = await (async () => {
      try {
        for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read());
        return "ended";
      } catch (error) {
        if (!(error instanceof Error)) throw error;
        return error.name;
      }
    })();
    expect(cut).not.toBe("ended");
    const next = await fetch(relay + "/v1/messages", claude("ok")).catch((error: Error) => error);
    expect(next).toBeInstanceOf(Error);
  } finally {
    await pool.stop();
  }
});

// Shuts the process's plugin service down for good, so it runs last.
test("plugin service shutdown releases the relay's port", async () => {
  const relay = ensureRelay("http://127.0.0.1:1")!;
  expect((await fetch(relay + "/cc/v1/status")).status).toBe(502);
  await shutdownPluginService();
  expect(await fetch(relay + "/cc/v1/status").catch((error: Error) => error)).toBeInstanceOf(Error);
  expect(ensureRelay("http://127.0.0.1:1")).toBeUndefined();
});
