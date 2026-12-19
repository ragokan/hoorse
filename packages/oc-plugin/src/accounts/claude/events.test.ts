import { afterAll, expect, spyOn, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  eventsGraceMs,
  sessionGenerations,
  stampTurn,
  subscribeSwitches,
  userTurn,
} from "./events";
import { marker, stripMarkers } from "./marker";
import { captureProblems } from "../../runtime/fixtures/problems";
import type { Diagnostic } from "../../runtime/diagnostics";
import { memoryContext } from "../../runtime/fixtures/storage";

const root = await mkdtemp(join(tmpdir(), "cc-proxy-events-"));
afterAll(() => rm(root, { recursive: true, force: true }));

async function until(predicate: () => boolean, timeout = 3000) {
  const deadline = Date.now() + timeout;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("SSE condition timed out");
    await Bun.sleep(5);
  }
}

/** A fresh token file under the shared root. */
async function tokenFile(value: string) {
  const path = join(root, crypto.randomUUID());
  await Bun.write(path, value);
  return path;
}

/** An event stream that sends `first` and then stays open. */
function openStream(
  first: string,
  hooks: {
    opened?(controller: ReadableStreamDefaultController<Uint8Array>): void;
    cancel?(): void;
  } = {},
) {
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        hooks.opened?.(controller);
        controller.enqueue(new TextEncoder().encode(first));
      },
      cancel: () => hooks.cancel?.(),
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
}

test("the OpenCode harness refuses production SSE ports and foreign token roots before fetch", async () => {
  const previous = process.env.OPENCODE_TEST_HOME;
  process.env.OPENCODE_TEST_HOME = root;
  const transport = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      async () => {
        throw new Error("must not fetch");
      },
      { preconnect: fetch.preconnect },
    ),
  );
  try {
    for (const options of [
      { url: "http://127.0.0.1:7474", tokenPath: await tokenFile("synthetic-api-token") },
      { url: "http://127.0.0.1:12345", tokenPath: `${root}-foreign/token` },
    ]) {
      let failures = 0;
      const client = subscribeSwitches({
        ...options,
        event() {},
        diagnostic() {
          failures++;
        },
      });
      try {
        await until(() => failures > 0);
      } finally {
        await client.close();
      }
    }
    expect(transport).not.toHaveBeenCalled();
  } finally {
    transport.mockRestore();
    if (previous === undefined) delete process.env.OPENCODE_TEST_HOME;
    else process.env.OPENCODE_TEST_HOME = previous;
  }
});

test("only switches for tracked OpenCode session IDs bump the next marker", () => {
  const generations = sessionGenerations();
  expect(generations.get("session")).toBe(0);
  for (const event of [
    null,
    {},
    { type: "quota", sessionKey: "session" },
    { type: "session.switch", sessionKey: "claude-uuid" },
  ])
    generations.event(event);
  expect(generations.get("session")).toBe(0);
  generations.event({ type: "session.switch", sessionKey: "session" });
  const token = marker({
    sessionID: "session",
    utility: false,
    generation: generations.get("session", "next"),
  });
  expect(stripMarkers([], token).routing?.generation).toBe(1);
});

test("SSE retries empty credentials, rereads after 401, parses split CRLF frames and reconnects", async () => {
  const tokenPath = await tokenFile("");
  const generations = sessionGenerations();
  generations.get("session");
  const auth: (string | null)[] = [];
  let requests = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      auth.push(request.headers.get("authorization"));
      requests++;
      if (requests === 1) {
        await Bun.write(tokenPath, "new-token\n");
        return new Response(null, { status: 401 });
      }
      if (requests > 2) return new Response(": idle\n\n");
      const encode = new TextEncoder();
      const body = new ReadableStream({
        start(controller) {
          for (const text of [
            ": heartbeat\r",
            "\n\r\n",
            "data: not-json\n\n",
            'event: session.switch\r\ndata: {"type":"session.switch",\r\ndata: "sessionKey":"session"}\r',
            "\n\r\n",
          ])
            controller.enqueue(encode.encode(text));
          controller.close();
        },
      });
      return new Response(body, { headers: { "content-type": "text/event-stream" } });
    },
  });
  const subscription = subscribeSwitches({
    url: server.url.origin,
    tokenPath,
    event: (value) => generations.event(value),
    retryMs: 10,
  });
  try {
    await Bun.sleep(20);
    expect(requests).toBe(0);
    await Bun.write(tokenPath, "old-token\n");
    await until(() => requests >= 3);
    expect(generations.get("session", "next")).toBe(1);
    expect(auth.slice(0, 3)).toEqual(["Bearer old-token", "Bearer new-token", "Bearer new-token"]);
  } finally {
    await subscription.close();
    await server.stop(true);
  }
});

test("proxy disconnect and reconnect restart retained Claude processes once per transition", async () => {
  const tokenPath = await tokenFile("fixture-only");
  let online = true;
  let connections = 0;
  let stream: ReadableStreamDefaultController<Uint8Array> | undefined;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    fetch() {
      if (!online) return new Response(null, { status: 503 });
      connections++;
      return openStream(": ready\n\n", { opened: (controller) => (stream = controller) });
    },
  });
  const generations = sessionGenerations();
  generations.get("session");
  const subscription = subscribeSwitches({
    url: server.url.origin,
    tokenPath,
    event: (value) => generations.event(value),
    changed: (connected) => generations.invalidate(connected),
    retryMs: 10,
  });
  try {
    await until(() => connections === 1);
    await Bun.sleep(20);
    const connected = generations.get("session");
    online = false;
    stream!.close();
    await until(() => generations.get("session") === connected + 1);
    await Bun.sleep(100);
    // Failed reconnects while the proxy is down must not churn markers.
    expect(generations.get("session")).toBe(connected + 1);
    online = true;
    await until(() => connections === 2);
    await Bun.sleep(20);
    expect(generations.get("session")).toBe(connected + 1);
    expect(generations.get("session", "reconnected")).toBe(connected + 2);
  } finally {
    await subscription.close();
    await server.stop(true);
  }
});

// The messages a context hook gets: model messages, the stored message's metadata on each.
type Message = Parameters<typeof userTurn>[0][number];
const prompt = (id: string): Message => ({
  id,
  role: "user",
  content: [{ type: "text", text: "go" }],
  metadata: { turnID: id },
});
const synthetic = (id: string): Message => ({
  id,
  role: "user",
  content: [{ type: "text", text: "a notice" }],
});
const reply = (
  ...parts: Extract<Extract<Message, { role: "assistant" }>["content"], readonly object[]>
): Message => ({ id: "msg_reply", role: "assistant", content: parts });
const localCall = { type: "tool-call" as const, id: "call_1", name: "read", input: {} };
const hostedCall = { ...localCall, providerExecuted: true };
const turnOf = (...messages: Message[]) => userTurn(messages);

test("a step's turn is the newest stamped prompt after the last assistant", () => {
  expect(turnOf(prompt("u1"))).toBe("u1");
  expect(turnOf(reply({ type: "text", text: "done" }), prompt("u2"), synthetic("n1"))).toBe("u2");
  // Steering admitted behind the prompt: the newest prompt is the turn.
  expect(turnOf(prompt("u1"), prompt("u2"))).toBe("u2");
});

test("a step without a prompt after the last assistant has no turn", () => {
  expect(turnOf()).toBeUndefined();
  // An earlier prompt belongs to an earlier turn, and a notice is no prompt: nothing stamps it.
  expect(turnOf(prompt("u1"), reply({ type: "text", text: "done" }))).toBeUndefined();
  expect(turnOf(reply({ type: "text", text: "done" }), synthetic("n1"))).toBeUndefined();
});

test("a step inside a tool loop has no turn, even with steering behind the results", () => {
  const results: Message = {
    role: "tool",
    content: [
      { type: "tool-result", id: "call_1", name: "read", result: { type: "text", value: "done" } },
    ],
  };
  expect(turnOf(prompt("u1"), reply(localCall), results)).toBeUndefined();
  // The results are still parked in Claude: steering waits for the next turn, as in the raw history.
  expect(turnOf(prompt("u1"), reply(localCall), results, prompt("u2"))).toBeUndefined();
  expect(turnOf(prompt("u1"), reply(localCall), prompt("u2"))).toBeUndefined();
});

test("a tool Claude ran itself does not park the turn", () => {
  const ran = reply(hostedCall, {
    type: "tool-result",
    id: "call_1",
    name: "read",
    result: { type: "text", value: "done" },
    providerExecuted: true,
  });
  expect(turnOf(prompt("u1"), ran, prompt("u2"))).toBe("u2");
});

test("the prompt hook stamps the prompt's message ID and keeps the metadata it had", () => {
  const plain = { messageID: "msg_1", metadata: undefined as Record<string, unknown> | undefined };
  stampTurn(plain);
  expect(plain.metadata).toEqual({ turnID: "msg_1" });
  const automated = {
    messageID: "msg_2",
    metadata: { automation: { id: "auto_1" } } as Record<string, unknown>,
  };
  stampTurn(automated);
  expect(automated.metadata).toEqual({ automation: { id: "auto_1" }, turnID: "msg_2" });
});

test("switch handoff waits until a new user turn, including steered tool continuations", () => {
  const generations = sessionGenerations();
  generations.invalidate(true);
  generations.get("parent");
  generations.get("child");
  generations.event({ type: "session.switch", sessionKey: "parent" });
  expect(generations.get("parent")).toBe(0);
  expect(generations.get("child", "child-turn")).toBe(0);
  expect(generations.get("parent")).toBe(0);
  expect(generations.get("parent", "next-turn")).toBe(1);
  expect(generations.get("parent", "next-turn")).toBe(1);
});

test("each offline user turn retries the launcher but tool steps retain its generation", () => {
  const generations = sessionGenerations();
  generations.get("session");
  generations.invalidate();
  expect(generations.get("session")).toBe(1);
  expect(generations.get("session", "first")).toBe(2);
  expect(generations.get("session")).toBe(2);
  expect(generations.get("session", "second")).toBe(3);
});

test("reconnection queues a handoff without disturbing a parked tool result", () => {
  const generations = sessionGenerations();
  generations.get("session");
  generations.invalidate();
  generations.invalidate(true);
  expect(generations.get("session")).toBe(1);
  expect(generations.get("session", "first")).toBe(2);
  expect(generations.get("session", "first")).toBe(2);
});

test("proxy client reports a network outage and stream EOF, recovers, and stays quiet on cancellation", async () => {
  const problems = captureProblems();
  const tokenPath = await tokenFile("SENTINEL_NETWORK_TOKEN");
  const ctx = memoryContext();
  const diagnostics: Diagnostic[] = [];
  let stream: ReadableStreamDefaultController<Uint8Array> | undefined;
  let connections = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    fetch() {
      connections++;
      return openStream(": ready\n\n", { opened: (controller) => (stream = controller) });
    },
  });
  const options = {
    url: "http://127.0.0.1:0",
    tokenPath,
    context: () => ctx,
    diagnostic: (entry: Diagnostic) => {
      diagnostics.push(entry);
    },
    retryMs: 2,
    event: () => {},
  };
  const subscription = subscribeSwitches(options);
  try {
    await until(() => diagnostics.length === 1);
    expect(diagnostics[0]).toMatchObject({ state: "failed", stage: "request" });
    options.url = server.url.origin;
    await until(() => diagnostics.length === 2);
    expect(diagnostics[1]).toMatchObject({ state: "recovered" });
    stream!.close();
    await until(() => diagnostics.length === 4 && connections >= 2);
    expect(diagnostics[2]).toMatchObject({
      state: "failed",
      stage: "events",
      reason: "stream_ended",
    });
    expect(diagnostics[3]).toMatchObject({ state: "recovered" });
    await subscription.close();
    expect(diagnostics).toHaveLength(4);
    expect(problems()).toHaveLength(2);
    expect(JSON.stringify([problems(), diagnostics])).not.toContain("SENTINEL_NETWORK_TOKEN");
  } finally {
    await subscription.close();
    await server.stop(true);
  }
});

test("the event stream's problem grace is 30 seconds unless ccProxyEventsGraceMs sets a valid one", () => {
  expect(eventsGraceMs({})).toBe(30_000);
  expect(eventsGraceMs({ ccProxyEventsGraceMs: 0 })).toBe(0);
  expect(eventsGraceMs({ ccProxyEventsGraceMs: 750 })).toBe(750);
  for (const invalid of [-1, Number.NaN, Number.POSITIVE_INFINITY, "750", null, true])
    expect(eventsGraceMs({ ccProxyEventsGraceMs: invalid })).toBe(30_000);
});

test("an outage that outlasts the stream's grace is one problem, and one that recovers inside it is none", async () => {
  const problems = captureProblems();
  const tokenPath = await tokenFile("grace-token");
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    fetch: () => openStream(": ready\n\n"),
  });
  function fixture(graceMs: number) {
    const ctx = memoryContext();
    const diagnostics: Diagnostic[] = [];
    const options = {
      url: "http://127.0.0.1:0",
      tokenPath,
      context: () => ctx,
      diagnostic: (entry: Diagnostic) => {
        diagnostics.push(entry);
      },
      retryMs: 5,
      graceMs,
      event: () => {},
    };
    return { ctx, diagnostics, options };
  }
  try {
    // Recovered inside the grace: the failed attempts leave no problem and no diagnostic.
    const brief = fixture(60_000);
    const recovering = subscribeSwitches(brief.options);
    try {
      // Several refused attempts first, so the grace has to hold across retries.
      await Bun.sleep(100);
      brief.options.url = server.url.origin;
      await Bun.sleep(100);
    } finally {
      await recovering.close();
    }
    expect(brief.diagnostics).toEqual([]);
    expect(problems()).toEqual([]);

    // Down past the grace: reported once, then coalesced.
    const lasting = fixture(80);
    const outage = subscribeSwitches(lasting.options);
    try {
      await until(() => lasting.diagnostics.length === 1);
      expect(lasting.diagnostics[0]).toMatchObject({ state: "failed", stage: "request" });
      await Bun.sleep(100);
      expect(lasting.diagnostics).toHaveLength(1);
      expect(problems()).toHaveLength(1);
    } finally {
      await outage.close();
    }
  } finally {
    await server.stop(true);
  }
});

test("proxy client token, HTTP and malformed-event failures coalesce and retain a sanitized recovery count", async () => {
  const problems = captureProblems();
  const tokenPath = join(root, "SENTINEL_PRIVATE_TOKEN_PATH");
  const ctx = memoryContext();
  const diagnostics: Diagnostic[] = [];
  let requests = 0;
  let events = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    fetch() {
      if (++requests <= 2) return new Response("SENTINEL_PRIVATE_BODY", { status: 503 });
      return openStream(
        'data: SENTINEL_BAD_JSON\n\ndata: SENTINEL_BAD_JSON\n\ndata: {"type":"ready"}\n\n',
      );
    },
  });
  const subscription = subscribeSwitches({
    url: server.url.origin,
    tokenPath,
    retryMs: 2,
    event: () => {
      events++;
    },
    context: () => ctx,
    diagnostic: (entry) => {
      diagnostics.push(entry);
    },
  });
  try {
    await until(() => diagnostics.length === 1);
    expect(diagnostics[0]).toMatchObject({
      state: "failed",
      stage: "token_read",
      reason: "ENOENT",
    });
    await Bun.write(tokenPath, "SENTINEL_TOKEN_VALUE");
    await until(() => events === 1 && diagnostics.length === 2);
    expect(problems()).toHaveLength(1);
    expect(diagnostics).toMatchObject([
      { state: "failed" },
      { state: "recovered", reason: "invalid_event" },
    ]);
    expect(diagnostics[1].attempts).toBeGreaterThanOrEqual(5);
    const saved = JSON.stringify([problems(), diagnostics]);
    for (const secret of [
      "SENTINEL_PRIVATE_TOKEN_PATH",
      "SENTINEL_TOKEN_VALUE",
      "SENTINEL_BAD_JSON",
      "SENTINEL_PRIVATE_BODY",
      server.url.origin,
    ])
      expect(saved).not.toContain(secret);
  } finally {
    await subscription.close();
    await server.stop(true);
  }
});

test("a frame beyond the 64 KiB bound ends the stream as event_too_large, and the next connection recovers", async () => {
  captureProblems();
  const tokenPath = join(root, "event-too-large-token");
  await Bun.write(tokenPath, "token");
  const diagnostics: Diagnostic[] = [];
  const delivered: unknown[] = [];
  let requests = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    fetch() {
      if (++requests === 1) return openStream(`data: ${"x".repeat(70 * 1024)}\n\n`);
      return openStream('data: {"type":"ready"}\n\n');
    },
  });
  const subscription = subscribeSwitches({
    url: server.url.origin,
    tokenPath,
    retryMs: 2,
    event: (event) => {
      delivered.push(event);
    },
    context: () => memoryContext(),
    diagnostic: (entry) => {
      diagnostics.push(entry);
    },
  });
  try {
    await until(() => diagnostics.length >= 2);
    expect(diagnostics[0]).toMatchObject({
      state: "failed",
      stage: "events",
      reason: "event_too_large",
    });
    expect(diagnostics[1]).toMatchObject({ state: "recovered", reason: "event_too_large" });
    expect(delivered).toHaveLength(1);
  } finally {
    await subscription.close();
    await server.stop(true);
  }
});

test("a proxy stream that errors is one sanitized problem, recovers, and stays quiet on close", async () => {
  const problems = captureProblems();
  const ctx = memoryContext();
  const diagnostics: Diagnostic[] = [];
  let stream: ReadableStreamDefaultController<Uint8Array> | undefined;
  let events = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    fetch: () =>
      openStream('data: {"type":"ready"}\n\n', { opened: (controller) => (stream = controller) }),
  });
  const subscription = subscribeSwitches({
    url: server.url.origin,
    tokenPath: await tokenFile("SENTINEL_TOKEN_VALUE"),
    retryMs: 2,
    event: () => {
      events++;
    },
    context: () => ctx,
    diagnostic: (entry) => {
      diagnostics.push(entry);
    },
  });
  try {
    await until(() => events === 1);
    stream!.error(new Error("SENTINEL_RAW_STREAM_ERROR"));
    await until(() => diagnostics.some((entry) => entry.state === "recovered"));
    expect(problems()).toHaveLength(1);
    expect(diagnostics[0]).toMatchObject({ state: "failed", stage: "events" });
    for (const secret of ["SENTINEL_RAW_STREAM_ERROR", "SENTINEL_TOKEN_VALUE"])
      expect(JSON.stringify([problems(), diagnostics])).not.toContain(secret);
    await subscription.close();
    expect(diagnostics).toHaveLength(2);
  } finally {
    await subscription.close();
    await server.stop(true);
  }
});

test("a proxy that accepts the event request but never answers is abandoned at the header deadline and retried", async () => {
  const tokenPath = await tokenFile("fixture-only");
  const diagnostics: Diagnostic[] = [];
  const changes: boolean[] = [];
  let requests = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    async fetch() {
      // The first connection is accepted and then ignored: no status line, no headers.
      if (++requests === 1) return new Promise<Response>(() => {});
      return openStream(": ready\n\n");
    },
  });
  const subscription = subscribeSwitches({
    url: server.url.origin,
    tokenPath,
    retryMs: 5,
    headerTimeoutMs: 40,
    event: () => {},
    changed: (connected) => {
      changes.push(connected);
    },
    diagnostic: (entry) => {
      diagnostics.push(entry);
    },
  });
  try {
    await until(() => requests >= 2 && changes.includes(true));
    expect(diagnostics[0]).toMatchObject({
      state: "failed",
      stage: "request",
      reason: "TimeoutError",
    });
  } finally {
    await subscription.close();
    await server.stop(true);
  }
});

test("an event stream that stops sending heartbeats is cancelled at the idle deadline and reconnected", async () => {
  const tokenPath = await tokenFile("fixture-only");
  const diagnostics: Diagnostic[] = [];
  const changes: boolean[] = [];
  let connections = 0;
  let cancelled = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    fetch() {
      connections++;
      // Headers and one frame, then silence: the connection stays open.
      return openStream(": connected\n\n", { cancel: () => void cancelled++ });
    },
  });
  const subscription = subscribeSwitches({
    url: server.url.origin,
    tokenPath,
    retryMs: 5,
    idleTimeoutMs: 40,
    event: () => {},
    changed: (connected) => {
      changes.push(connected);
    },
    diagnostic: (entry) => {
      diagnostics.push(entry);
    },
  });
  try {
    // Accepting the second request does not mean the client has seen its headers yet.
    await until(() => connections >= 2 && cancelled >= 1 && changes.length >= 3);
    expect(changes.slice(0, 3)).toEqual([true, false, true]);
    expect(diagnostics[0]).toMatchObject({
      state: "failed",
      stage: "events",
      reason: "TimeoutError",
    });
  } finally {
    await subscription.close();
    await server.stop(true);
  }
});

test("reconnect waits double up to the retry cap and start over after the proxy delivers an event", async () => {
  const tokenPath = await tokenFile("fixture-only");
  const requests: number[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch() {
      requests.push(performance.now());
      // Two refusals, then a stream that delivers one event and ends, then refusals again.
      if (requests.length !== 3) return new Response("unavailable", { status: 503 });
      return new Response('data: {"type":"session.switch","sessionKey":"tracked"}\n\n', {
        headers: { "content-type": "text/event-stream" },
      });
    },
  });
  const events: unknown[] = [];
  const subscription = subscribeSwitches({
    url: server.url.origin,
    tokenPath,
    retryMs: 40,
    event: (value) => {
      events.push(value);
    },
  });
  try {
    await until(() => requests.length >= 6);
    const gaps = requests.slice(1).map((at, index) => at - requests[index]);
    expect(events).toHaveLength(1);
    // 40 ms, then 80 ms; the event resets the wait to 40 ms (160 ms without a reset), after which
    // it doubles again to 80 ms. Timers only run late, so each lower bound is exact.
    expect(gaps[0]).toBeGreaterThanOrEqual(35);
    expect(gaps[1]).toBeGreaterThanOrEqual(75);
    expect(gaps[2]).toBeGreaterThanOrEqual(35);
    expect(gaps[2]).toBeLessThan(120);
    expect(gaps[3]).toBeGreaterThanOrEqual(75);
    expect(gaps[3]).toBeLessThan(200);
  } finally {
    await subscription.close();
    await server.stop(true);
  }
});

test("an unreachable proxy's retry backoff does not keep an otherwise-idle process alive", async () => {
  const tokenPath = await tokenFile("fixture-only");
  // A port nothing listens on: every attempt is refused at once, leaving only the backoff timer.
  const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const url = probe.url.origin;
  await probe.stop(true);
  const child = Bun.spawn(
    [
      process.execPath,
      "--eval",
      `
    import { subscribeSwitches } from ${JSON.stringify(join(import.meta.dir, "events.ts"))};
    subscribeSwitches({ url: ${JSON.stringify(url)}, tokenPath: ${JSON.stringify(tokenPath)}, retryMs: 20, event() {} });
    console.log("subscribed");
  `,
    ],
    {
      cwd: join(import.meta.dir, "../../.."),
      env: { PATH: process.env.PATH, HOME: root, OPENCODE_TEST_HOME: root },
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  try {
    const outcome = await Promise.race([
      child.exited,
      Bun.sleep(3000).then(() => "still_alive" as const),
    ]);
    expect(outcome).toBe(0);
    expect(await new Response(child.stdout).text()).toContain("subscribed\n");
  } finally {
    child.kill();
  }
});
