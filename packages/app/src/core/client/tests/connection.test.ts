// QuickJS-side cases of the shared DaemonClient that packages/client/src/connection.test.ts (Bun) does not
// run: liveness pings, the overdue heartbeat, an overdue resume check and a shutdown status that is no restart
// acknowledgement. The rest of that suite runs once, in Bun; wire-capture.test.ts drives the client on NSH.
import { expect, test } from "nsh/test";
import { DaemonClient, type DaemonTransport, type Logger } from "../daemon-client.js";

const realSetTimeout = globalThis.setTimeout;
const sleep = (ms: number) =>
  new Promise<void>((resolve) => realSetTimeout(resolve, ms));

/** Replaces Date.now with `now`'s; returns the restore (bun:test's spyOn(Date, "now")). */
function fakeDateNow(now: () => number): () => void {
  const original = Date.now;
  Date.now = now;
  return () => {
    Date.now = original;
  };
}

/**
 * A controllable setTimeout/clearTimeout pair sharing the fake Date.now clock `now` (the client
 * reads Date.now for its deadlines, so the two move together). `jump` moves the clock at once and
 * then fires everything due — a timer then observes itself late, as after a real suspension. The
 * test file's own `sleep` uses the real timer captured below, so flushes still work under a fake
 * clock.
 *
 * `fireDue` runs due callbacks back to back without draining microtasks between them, so `jump`
 * is only valid where a single timer is due per jump — as at every current site (one verification
 * deadline, one heartbeat timer, or one liveness probe). A site with several timers due together
 * would need a microtask flush between callbacks to match a real event loop.
 */
function fakeTimers(now: () => number, setNow: (value: number) => void) {
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  let nextId = 1;
  const timers = new Map<
    number,
    { due: number; callback: (...args: unknown[]) => void; args: unknown[] }
  >();
  (globalThis as Record<string, unknown>).setTimeout = (
    callback: (...args: unknown[]) => void,
    ms?: number,
    ...args: unknown[]
  ) => {
    const id = nextId++;
    timers.set(id, { due: now() + (Number(ms) || 0), callback, args });
    return id;
  };
  (globalThis as Record<string, unknown>).clearTimeout = (id?: unknown) => {
    if (typeof id === "number") timers.delete(id);
  };
  const fireDue = () => {
    for (let guard = 0; guard < 10_000; guard++) {
      let earliest: [number, { due: number }] | undefined;
      for (const entry of timers) {
        if (entry[1].due <= now() && (!earliest || entry[1].due < earliest[1].due))
          earliest = entry as [number, { due: number }];
      }
      if (!earliest) return;
      const timer = timers.get(earliest[0])!;
      timers.delete(earliest[0]);
      timer.callback(...timer.args);
    }
    throw new Error("fake timers did not settle");
  };
  return {
    jump(ms: number) {
      setNow(now() + ms);
      fireDue();
    },
    restore() {
      globalThis.setTimeout = realSetTimeout;
      globalThis.clearTimeout = realClearTimeout;
    },
  };
}
function recordTransitions(transitions: object[]): Logger {
  return {
    debug(fields, message) {
      if (message === "DaemonClientTransition") transitions.push(fields);
    },
    info() {},
    warn() {},
    error() {},
  };
}

const HELLO_ACK = JSON.stringify({
  type: "session",
  message: {
    type: "status",
    payload: {
      permissions: ["daemon.read", "daemon.manage", "files.read", "files.write"],
      status: "server_info",
      serverId: "test",
      hostname: null,
      version: null,
    },
  },
});

function connection(options: { reconnect?: boolean; logger?: Logger } = {}) {
  const sent: { type: string; message?: { type: string; requestId?: string } }[] = [];
  const closes: { code?: number; reason?: string }[] = [];
  let receive = (_data: unknown) => {};
  let open = () => {};
  let closed = (_event?: unknown) => {};
  const transport: DaemonTransport = {
    send(data) {
      const frame = JSON.parse(String(data));
      sent.push(frame);
      if (frame.type === "hello") receive(HELLO_ACK);
    },
    close(code, reason) {
      closes.push({ code, reason });
    },
    onMessage(handler) {
      receive = (data) => handler(data, typeof data !== "string");
      return () => {};
    },
    onOpen(handler) {
      open = handler;
      return () => {};
    },
    onClose(handler) {
      closed = handler;
      return () => {};
    },
    onError() {
      return () => {};
    },
  };
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "test",
    transportFactory: () => ({ ...transport }),
    reconnect: { enabled: options.reconnect ?? false },
    ...(options.logger ? { logger: options.logger } : {}),
  });
  return {
    client,
    closes,
    sent,
    open: () => open(),
    establish: async () => {
      const connecting = client.connect();
      open();
      await connecting;
    },
    disconnect: (event?: unknown) => closed(event),
    receive: (message: unknown) => receive(JSON.stringify({ type: "session", message })),
    pong: () => receive('{"type":"pong"}'),
    answerPing: (at: number) => {
      const ping = sent.findLast((frame) => frame.message?.type === "ping")!.message!;
      const payload = { requestId: ping.requestId, clientSentAt: at, serverReceivedAt: at };
      receive(
        JSON.stringify({
          type: "session",
          message: { type: "pong", payload: { ...payload, serverSentAt: at } },
        }),
      );
    },
  };
}

// A late resume check after exactly 60 s of silence replaces the socket; the 30 s case in packages/client verifies instead.
test("resume verification replaces a socket silent for exactly a minute when its check expires overdue", async () => {
  let now = 1_000_000;
  const restoreDate = fakeDateNow(() => now);
  const clock = fakeTimers(
    () => now,
    (value) => {
      now = value;
    },
  );
  const transitions: object[] = [];
  const h = connection({ reconnect: true, logger: recordTransitions(transitions) });
  try {
    await h.establish();
    h.client.setSuspendDetection(true, { verifyBeforeReconnect: true });
    h.client.ensureConnected({ resume: true });
    expect(h.sent.filter((frame) => frame.message?.type === "ping")).toHaveLength(1);
    expect(h.client.isConnected).toBe(true);

    // Exactly RESUME_REPLACE_SILENCE_MS of silence, 50 s late: the < edge is pinned, so <= would verify.
    clock.jump(60_000);
    await sleep(10);
    expect(h.client.isConnected).toBe(false);
    expect(
      transitions.some((entry) => Reflect.get(entry, "reasonCode") === "suspended"),
    ).toBe(true);
    expect(h.closes).toContainEqual({ code: 1001, reason: "Reconnecting after sleep" });
    expect(h.sent.filter((frame) => frame.type === "hello")).toHaveLength(1);
    h.open();
    await sleep(10);
    expect(h.client.isConnected).toBe(true);
    expect(h.sent.filter((frame) => frame.type === "hello")).toHaveLength(2);
  } finally {
    try {
      await h.client.close();
    } finally {
      clock.restore();
      restoreDate();
    }
  }
});

test("a 15-second presence subscription leaves liveness pings at 10 seconds", async () => {
  let now = 1_000_000;
  const restoreDate = fakeDateNow(() => now);
  const clock = fakeTimers(() => now, (value) => { now = value; });
  const h = connection();
  const pings = () => h.sent.filter((frame) => frame.type === "ping").length;
  let ticks = 0;
  const stop = h.client.subscribeHeartbeatTick(() => { ticks++; }, 15_000);
  try {
    await h.establish();
    clock.jump(9_999);
    expect(pings()).toBe(0);
    expect(ticks).toBe(0);
    clock.jump(1);
    expect(pings()).toBe(1);
    expect(ticks).toBe(0);
    h.pong();
    await sleep(0);

    clock.jump(5_000);
    expect(ticks).toBe(1);
    expect(pings()).toBe(1);
    clock.jump(5_000);
    expect(pings()).toBe(2);
    expect(ticks).toBe(1);
    h.pong();
    await sleep(0);

    clock.jump(5_000);
    stop();
    clock.jump(5_000);
    expect(pings()).toBe(3);
    expect(ticks).toBe(1);
    h.pong();
  } finally {
    stop();
    try {
      await h.client.close();
    } finally {
      clock.restore();
      restoreDate();
    }
  }
});

// The 10 s liveness heartbeat lands 21 s late, 31 s after the last frame: verify first, or replace at once.
for (const verifyBeforeReconnect of [true, false]) {
  test(`an overdue heartbeat timer ${verifyBeforeReconnect ? "verifies" : "replaces"} a socket silent for 31 seconds`, async () => {
    let now = 1_000_000;
    const restoreDate = fakeDateNow(() => now);
    const clock = fakeTimers(
      () => now,
      (value) => {
        now = value;
      },
    );
    const transitions: object[] = [];
    const h = connection({ reconnect: true, logger: recordTransitions(transitions) });
    try {
      h.client.setSuspendDetection(true, { verifyBeforeReconnect });
      await h.establish();
      clock.jump(31_000);
      await sleep(10);
      if (verifyBeforeReconnect) {
        // The gate verifies: a fresh probe goes out and the socket is kept.
        expect(h.client.isConnected).toBe(true);
        expect(h.closes).toEqual([]);
        expect(h.sent.filter((frame) => frame.type === "hello")).toHaveLength(1);
        expect(h.sent.filter((frame) => frame.message?.type === "ping")).toHaveLength(1);
        h.answerPing(now);
        await sleep(10);
        expect(h.client.isConnected).toBe(true);
        expect(h.sent.filter((frame) => frame.type === "hello")).toHaveLength(1);
      } else {
        // The gate replaces at once, with the suspended reason.
        expect(h.client.isConnected).toBe(false);
        expect(
          transitions.some((entry) => Reflect.get(entry, "reasonCode") === "suspended"),
        ).toBe(true);
        expect(h.closes).toContainEqual({ code: 1001, reason: "Reconnecting after sleep" });
        h.open();
        await sleep(10);
        expect(h.client.isConnected).toBe(true);
        expect(h.sent.filter((frame) => frame.type === "hello")).toHaveLength(2);
      }
    } finally {
      try {
        await h.client.close();
      } finally {
        clock.restore();
        restoreDate();
      }
    }
  });
}

test("shutdown status cannot acknowledge a submitted restart with the same ID", async () => {
  const h = connection();
  await h.establish();
  try {
    const request = h.client.restartServer();
    void request.catch(() => undefined);
    const requestId = h.sent.at(-1)!.message!.requestId;
    h.receive({
      type: "status",
      payload: { status: "shutdown_requested", requestId, clientId: "test" },
    });
    h.disconnect({ code: 1006 });
    await expect(request).rejects.toMatchObject({ code: "DAEMON_CONNECTION_LOST" });
  } finally {
    await h.client.close();
  }
});

