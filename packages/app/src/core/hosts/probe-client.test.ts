// The probe-shaped client end to end: probeHost() with no createClient dep builds the real DaemonClient as
// probe.ts's defaultClient does (check:true, reconnect off, password auth, 4 s connect and hello timeouts)
// over a scripted socket patched in as globalThis.WebSocket. Five daemon answers, asserted as probeHost's
// exact result or error: hello answered, refused (hello.rejected, close 4401), dropped after the hello (1013),
// never answered with a short probe deadline, and never answered under the client's own 4 s hello deadline.
// Timers are faked, and advancing past every deadline after a failure pins that no second socket opens.
import { describe, expect, test } from "nsh/test";
import nshJson from "../../../nsh.json";
import { fakeTime, flushMicrotasks } from "../client/tests/fake-time";
import { HostProbeError, probeHost } from "./probe";
import { HostConnection } from "./connection";
import { HostRegistry } from "./registry";
import { useNativeConnect } from "./websocket";

const URL_ = "ws://127.0.0.1:3737/ws";
const PASSWORD = "daemon-secret";
const CLIENT_ID = "probe-client-1";

/** The daemon's answer to a good hello: a session status carrying server_info. */
function serverInfoFrame() {
  return {
    type: "session",
    message: {
      type: "status",
      payload: {
        status: "server_info",
        serverId: "srv_probe",
        hostname: "probe-host",
        version: "0.8.20",
        permissions: ["daemon.read"],
      },
    },
  };
}

type Listener = (event: unknown) => void;

/** A scripted global WebSocket at the shape createWebSocketTransportFactory drives. */
class FakeSocket {
  readyState = 0;
  binaryType: string | undefined;
  bufferedAmount = 0;
  readonly sent: string[] = [];
  readonly closes: Array<{ code?: number; reason?: string }> = [];
  private closed = false;
  private readonly listeners = new Map<string, Set<Listener>>();
  constructor(
    readonly url: string,
    readonly protocols?: string[],
  ) {}
  addEventListener(type: string, listener: Listener) {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }
  removeEventListener(type: string, listener: Listener) {
    this.listeners.get(type)?.delete(listener);
  }
  send(data: unknown) {
    this.sent.push(String(data));
  }
  close(code?: number, reason?: string) {
    this.closes.push({ code, reason });
    this.finishClose(code ?? 1000, reason ?? "");
  }
  /** The handshake opens. */
  open() {
    this.readyState = 1;
    this.fire("open", {});
  }
  /** The daemon sends one JSON frame. */
  reply(message: unknown) {
    this.fire("message", { data: JSON.stringify(message) });
  }
  /** The daemon drops the socket with this close code. */
  drop(code: number, reason = "") {
    this.finishClose(code, reason);
  }
  get isClosed() {
    return this.closed;
  }
  private finishClose(code: number, reason: string) {
    if (this.closed) return;
    this.closed = true;
    this.readyState = 3;
    this.fire("close", { code, reason });
  }
  private fire(type: string, event: unknown) {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener(event);
  }
}

/** Patches globalThis.WebSocket with recording FakeSockets; restore() undoes it. */
function fakeWebSockets() {
  const sockets: FakeSocket[] = [];
  const globals = globalThis as unknown as { WebSocket?: unknown };
  const saved = globals.WebSocket;
  globals.WebSocket = class extends FakeSocket {
    constructor(url: string, protocols?: string[]) {
      super(url, protocols);
      sockets.push(this);
    }
  };
  // These tests script the global WebSocket: a native host's connect is out of the way.
  useNativeConnect(null);
  return {
    sockets,
    restore() {
      if (saved === undefined) delete globals.WebSocket;
      else globals.WebSocket = saved;
      useNativeConnect(undefined);
    },
  };
}

async function firstSocket(sockets: FakeSocket[]): Promise<FakeSocket> {
  for (let i = 0; i < 200 && sockets.length === 0; i++) await Promise.resolve();
  if (!sockets[0]) throw new Error("the probe never dialled its socket");
  return sockets[0];
}

async function probeError(promise: Promise<unknown>): Promise<HostProbeError> {
  try {
    await promise;
  } catch (error) {
    expect(error instanceof HostProbeError).toBe(true);
    return error as HostProbeError;
  }
  throw new Error("the probe resolved where a refusal was scripted");
}

function errorFields(error: HostProbeError) {
  return {
    message: error.message,
    reason: error.reason,
    lastError: error.lastError,
    authFailureReason: error.authFailureReason,
    incompatibleProtocol: error.incompatibleProtocol,
    helloDelayed: error.helloDelayed,
    failureCode: error.failureCode,
  };
}

/** Starts a real probe (defaultClient) and opens its socket; returns the socket after the hello. */
async function probingHello(sockets: FakeSocket[], timeoutMs?: number) {
  const promise = probeHost({
    url: URL_,
    password: PASSWORD,
    clientId: CLIENT_ID,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  });
  const socket = await firstSocket(sockets);
  socket.open();
  await flushMicrotasks();
  return { promise, socket };
}

function helloFrame(socket: FakeSocket) {
  expect(socket.sent).toHaveLength(1);
  return JSON.parse(socket.sent[0]!) as Record<string, unknown>;
}

/** The whole hello defaultClient sends, in every case: password auth, check:true, this id. */
function expectedHello() {
  return {
    type: "hello",
    clientId: CLIENT_ID,
    clientType: "mobile",
    protocolVersion: 2,
    auth: { kind: "password", password: PASSWORD },
    // APP_VERSION's value (hosts/connection.ts:106) from nsh.json, as app-version.test.ts reads it:
    // a literal here went stale with every version bump.
    appVersion: `nsh-${nshJson.version}`,
    check: true,
  };
}

describe("probeHost over a real DaemonClient (defaultClient's config)", () => {
  test("success: the hello is answered, who answered is read, the socket is closed, no redial", async () => {
    const clock = fakeTime();
    const web = fakeWebSockets();
    try {
      const { promise, socket } = await probingHello(web.sockets);
      expect(helloFrame(socket)).toEqual(expectedHello());
      socket.reply(serverInfoFrame());
      expect(await promise).toEqual({ serverId: "srv_probe", hostname: "probe-host", version: "0.8.20" });
      await flushMicrotasks();
      expect(socket.isClosed).toBe(true);
      clock.advance(120_000);
      await flushMicrotasks();
      expect(web.sockets).toHaveLength(1);
    } finally {
      web.restore();
      clock.restore();
    }
  });

  test("hello.rejected: Incorrect password, with the auth reason kept and no redial", async () => {
    const clock = fakeTime();
    const web = fakeWebSockets();
    try {
      const { promise, socket } = await probingHello(web.sockets);
      const failed = probeError(promise);
      expect(helloFrame(socket)).toEqual(expectedHello());
      socket.reply({ type: "hello.rejected", reason: "incorrect_password", accepts: ["password"] });
      socket.drop(4401, "Unauthorized");
      expect(errorFields(await failed)).toEqual({
        message: "Incorrect password",
        reason: "Incorrect password",
        lastError: "Incorrect password",
        authFailureReason: "incorrect_password",
        incompatibleProtocol: false,
        helloDelayed: false,
        failureCode: null,
      });
      await flushMicrotasks();
      // reconnect:{enabled:false}: past every backoff, still the one socket.
      clock.advance(120_000);
      await flushMicrotasks();
      expect(web.sockets).toHaveLength(1);
    } finally {
      web.restore();
      clock.restore();
    }
  });

  test("HostConnection retry does not dial a refused password and reconnect uses the new password", async () => {
    const clock = fakeTime();
    const web = fakeWebSockets();
    const registry = new HostRegistry({ persist: false, includeLocal: false });
    const { entry } = await registry.upsertHost({ serverId: "srv_probe", url: URL_, password: PASSWORD }, { localServerId: null });
    const connection = new HostConnection(() => registry.entry(entry.id)!, registry);
    try {
      const initial = connection.connect().catch(() => {});
      const socket = await firstSocket(web.sockets);
      socket.open();
      await flushMicrotasks();
      expect(helloFrame(socket).auth).toEqual({ kind: "password", password: PASSWORD });
      socket.reply({ type: "hello.rejected", reason: "incorrect_password", accepts: ["password"] });
      socket.drop(4401, "Unauthorized");
      await initial;
      expect(connection.authFailure()).toBe("incorrect_password");
      connection.retry();
      await flushMicrotasks();
      clock.advance(120_000);
      await flushMicrotasks();
      expect(web.sockets).toHaveLength(1);
      await registry.updateRemote(entry.id, { password: "new-password" });
      const connected = connection.reconnect();
      await flushMicrotasks();
      expect(web.sockets).toHaveLength(2);
      const replacement = web.sockets[1]!;
      replacement.open();
      await flushMicrotasks();
      expect(helloFrame(replacement).auth).toEqual({ kind: "password", password: "new-password" });
      replacement.reply(serverInfoFrame());
      await connected;
      expect(connection.status()).toBe("online");
    } finally {
      await connection.close();
      web.restore();
      clock.restore();
    }
  });

  test("dropped with close 1013 after the hello: helloDelayed from lastCloseCode", async () => {
    const clock = fakeTime();
    const web = fakeWebSockets();
    try {
      const { promise, socket } = await probingHello(web.sockets);
      const failed = probeError(promise);
      expect(helloFrame(socket)).toEqual(expectedHello());
      socket.drop(1013, "");
      expect(errorFields(await failed)).toEqual({
        message: "Transport closed (code 1013)",
        reason: "Transport closed (code 1013)",
        lastError: "Transport closed (code 1013)",
        authFailureReason: null,
        incompatibleProtocol: false,
        helloDelayed: true,
        failureCode: null,
      });
      await flushMicrotasks();
      clock.advance(120_000);
      await flushMicrotasks();
      expect(web.sockets).toHaveLength(1);
    } finally {
      web.restore();
      clock.restore();
    }
  });

  test("hello never answered: the probe deadline fires while isAwaitingHello, helloDelayed set", async () => {
    const clock = fakeTime();
    const web = fakeWebSockets();
    try {
      const { promise, socket } = await probingHello(web.sockets, 500);
      const failed = probeError(promise);
      // The hello went out and nothing came back: the client is awaiting it.
      expect(helloFrame(socket)).toEqual(expectedHello());
      clock.advance(500);
      expect(errorFields(await failed)).toEqual({
        message: "Connection timed out",
        reason: "Connection timed out",
        lastError: null,
        authFailureReason: null,
        incompatibleProtocol: false,
        helloDelayed: true,
        failureCode: null,
      });
      await flushMicrotasks();
      expect(socket.isClosed).toBe(true);
    } finally {
      web.restore();
      clock.restore();
    }
  });

  test("hello never answered, default deadlines: the client's 4 s hello timer fires first, Hello timed out", async () => {
    const clock = fakeTime();
    const web = fakeWebSockets();
    try {
      // No timeoutMs override: probe's default deadline is 4000+4000+250 (probe.ts:154), so
      // the DaemonClient's own helloTimeoutMs 4000 (probe.ts:104,138; armed at
      // daemon-client.ts:1249 after the socket opens) settles the probe first.
      const { promise, socket } = await probingHello(web.sockets);
      let settled = false;
      const failed = probeError(promise).then((error) => {
        settled = true;
        return error;
      });
      expect(helloFrame(socket)).toEqual(expectedHello());
      clock.advance(3_999);
      await flushMicrotasks();
      expect(settled).toBe(false);
      clock.advance(1);
      await flushMicrotasks();
      expect(settled).toBe(true);
      expect(errorFields(await failed)).toEqual({
        message: "Hello timed out",
        reason: "Hello timed out",
        lastError: "Hello timed out",
        authFailureReason: null,
        incompatibleProtocol: false,
        helloDelayed: true,
        failureCode: null,
      });
      expect(socket.isClosed).toBe(true);
      clock.advance(120_000);
      await flushMicrotasks();
      expect(web.sockets).toHaveLength(1);
    } finally {
      web.restore();
      clock.restore();
    }
  });
});
