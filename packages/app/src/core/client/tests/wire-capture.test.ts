// Wire capture for the DaemonClient calls the Hoorse nsh app makes, on NSH's QuickJS: the client is built as
// src/core/hosts/connection.ts builds it, over a scripted WebSocket behind the app's own transport factory. Each
// member is called and the exact JSON (and binary) frames it sends are asserted, then a scripted reply built from
// the protocol schemas is checked against the exact result. Request ids fold to "<requestId>".
// The client's own logic (reconnect, verification, routes, compressed frames, opencode.call and the
// connected-clients subscription) runs once, in Bun, in packages/client/src; opencode.events is smoked
// here, and hosts/client-wire.test.ts reads compressed frames on QuickJS.
import { expect, test } from "nsh/test";
import {
  DaemonAuthenticationError,
  DaemonClient,
  getDaemonAuthFailureReason,
  type ConnectionState,
  type DaemonClientConfig,
} from "../daemon-client";
import { fakeTime, flushMicrotasks } from "./fake-time";
import type { WebSocketFactory, WebSocketLike } from "../daemon-client-transport-types";
import { encodeFileTransferFrame, FileTransferOpcode } from "@hoorse/protocol/binary-frames/file-transfer";

const URL_ = "ws://127.0.0.1:3737/ws";
const CLIENT_ID = "wire-client-1";
const SERVER_ID = "srv-wire-1";
const TOKEN = "wire-local-credential";
const ICON_KEY = "a".repeat(64);
const ICON_LOOKUP_KEY = "c".repeat(64);
const MACHINE_ID = "b".repeat(32);

const quietLogger = { debug() {}, info() {}, warn() {}, error() {} };

function serverInfoPayload(overrides: Record<string, unknown> = {}) {
  return {
    status: "server_info",
    protocolVersion: 2,
    serverId: SERVER_ID,
    hostname: "wirehost",
    version: "0.8.19",
    permissions: ["daemon.read", "daemon.manage", "session.read", "files.read"],
    deleteMovesToTrash: true,
    completionNotifications: true,
    features: { connectedClients: true, sessionPins: true },
    ...overrides,
  };
}

const HELLO = {
  type: "hello",
  clientId: CLIENT_ID,
  clientType: "mobile",
  protocolVersion: 2,
  auth: { kind: "localCredential", token: TOKEN },
  appVersion: "nsh-0.8.20",
  // platformLabel("studio", macos 26.1) via clientInfoOf (hosts/client-info.ts).
  clientInfo: { platform: "desktop", name: "studio", osVersion: "macOS 26.1" },
  compression: ["deflate"],
};
/** Deterministic form for frame and result assertions: sorted keys, ids/times folded. */
function normalize(value: unknown): any {
  if (Array.isArray(value)) return value.map(normalize);
  if (value && typeof value === "object") {
    if (value instanceof Uint8Array) return [...value];
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (key === "requestId" && typeof v === "string") out[key] = "<requestId>";
      else if (key === "target" && typeof v === "string") out[key] = "<requestId>";
      else if (key === "clientSentAt") out[key] = "<clientSentAt>";
      else out[key] = normalize(v);
    }
    return out;
  }
  return value;
}

async function until(condition: () => boolean, what: string, timeout = 4000): Promise<void> {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeout) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

type Listener = (...args: unknown[]) => void;

interface CapturedFrame {
  socket: number;
  kind: "text" | "binary";
  /** Parsed JSON for text frames. */
  json?: any;
  bytes?: Uint8Array;
}

/** A scripted WebSocket: the test opens it, feeds it messages and closes it from the server side. */
class FakeSocket implements WebSocketLike {
  readyState = 0;
  bufferedAmount = 0;
  binaryType = "";
  readonly closes: [number | undefined, string | undefined][] = [];
  private readonly listeners = new Map<string, Set<Listener>>();

  constructor(
    readonly url: string,
    private readonly harness: Harness,
    readonly index: number,
  ) {}

  addEventListener(event: string, listener: Listener): void {
    const set = this.listeners.get(event) ?? new Set<Listener>();
    set.add(listener);
    this.listeners.set(event, set);
  }

  removeEventListener(event: string, listener: Listener): void {
    this.listeners.get(event)?.delete(listener);
  }

  send(data: string | Uint8Array | ArrayBuffer): void {
    if (this.readyState !== 1) throw new Error(`WebSocket is not open (readyState=${this.readyState})`);
    if (typeof data === "string") {
      this.harness.record({ socket: this.index, kind: "text", json: JSON.parse(data) });
    } else {
      const bytes = data instanceof Uint8Array ? new Uint8Array(data) : new Uint8Array(new Uint8Array(data));
      this.harness.record({ socket: this.index, kind: "binary", bytes });
    }
  }

  close(code?: number, reason?: string): void {
    this.closes.push([code, reason]);
    // As a browser's: only 1000 and 3000-4999 are legal; the transport retries other codes with 1000.
    if (code !== undefined && code !== 1000 && (code < 3000 || code > 4999)) {
      throw new RangeError(`Invalid close code ${code}`);
    }
    if (this.readyState === 3) return;
    this.readyState = 3;
    const event = { type: "close", code: code ?? 1005, reason: reason ?? "", wasClean: true };
    queueMicrotask(() => this.emit("close", event));
  }

  openFromServer(): void {
    this.readyState = 1;
    this.emit("open", { type: "open" });
  }

  messageFromServer(data: string | Uint8Array): void {
    this.emit("message", { type: "message", data });
  }

  closeFromServer(code: number, reason: string): void {
    this.readyState = 3;
    this.emit("close", { type: "close", code, reason, wasClean: true });
  }

  private emit(event: string, payload: unknown): void {
    for (const listener of [...(this.listeners.get(event) ?? [])]) listener(payload);
  }
}

class Harness {
  readonly sockets: FakeSocket[] = [];
  readonly frames: CapturedFrame[] = [];
  readonly dials: string[] = [];
  private readonly requestIds = new Set<string>();

  readonly factory: WebSocketFactory = (url) => {
    this.dials.push(url);
    const socket = new FakeSocket(url, this, this.sockets.length);
    this.sockets.push(socket);
    return socket;
  };

  record(frame: CapturedFrame): void {
    // Every request id the client sends is non-empty and unique within this harness;
    // the assertions below then fold ids to "<requestId>" without losing that check.
    // (The cancel frame's target repeats the call's id by design and is not counted.)
    if (frame.kind === "text") {
      const id = frame.json?.message?.requestId;
      if (typeof id === "string") {
        if (id.length === 0) throw new Error("client sent an empty requestId");
        if (this.requestIds.has(id)) throw new Error(`client sent a duplicate requestId: ${id}`);
        this.requestIds.add(id);
      }
    }
    this.frames.push(frame);
  }

  socket(index: number): FakeSocket {
    const socket = this.sockets[index];
    if (!socket) throw new Error(`no socket ${index} yet (have ${this.sockets.length})`);
    return socket;
  }

  /** One daemon -> client session message on a socket. */
  session(index: number, type: string, payload: unknown): void {
    this.socket(index).messageFromServer(JSON.stringify({ type: "session", message: { type, payload } }));
  }

  async waitFrame(
    predicate: (frame: CapturedFrame) => boolean,
    what: string,
    from = 0,
  ): Promise<CapturedFrame> {
    await until(() => this.frames.slice(from).some(predicate), what);
    return this.frames.slice(from).find(predicate)!;
  }

  waitSession(index: number, type: string, from = 0): Promise<CapturedFrame> {
    return this.waitFrame(
      (f) => f.socket === index && f.json?.type === "session" && f.json?.message?.type === type,
      `a ${type} frame`,
      from,
    );
  }
}

function requestIdOf(frame: CapturedFrame): string {
  const id = frame.json?.message?.requestId;
  if (typeof id !== "string") throw new Error(`frame has no requestId: ${JSON.stringify(frame.json)}`);
  return id;
}

function expectSessionFrame(frame: CapturedFrame, messageWithoutId: Record<string, unknown>): void {
  expect(normalize(frame.json)).toEqual({
    type: "session",
    message: { ...messageWithoutId, requestId: "<requestId>" },
  });
}

/** The frame layout of the protocol's binary file transfers, decoded by hand. */
function decodeBinary(frame: CapturedFrame): any {
  const bytes = frame.bytes!;
  const opcode = bytes[0]!;
  const idLength = bytes[1]!;
  const requestId = new TextDecoder().decode(bytes.subarray(2, 2 + idLength));
  const rest = bytes.subarray(2 + idLength);
  if (opcode === FileTransferOpcode.FileBegin) {
    const metaLength = new DataView(rest.buffer, rest.byteOffset, rest.byteLength).getUint16(0);
    return normalize({
      binary: "file-begin",
      opcode,
      requestId,
      metadata: JSON.parse(new TextDecoder().decode(rest.subarray(2, 2 + metaLength))),
    });
  }
  if (opcode === FileTransferOpcode.FileChunk) {
    return normalize({ binary: "file-chunk", opcode, requestId, payload: [...rest] });
  }
  return normalize({ binary: "file-end", opcode, requestId });
}

function makeClient(harness: Harness, overrides: Record<string, unknown> = {}): DaemonClient {
  const config: Record<string, unknown> = {
    url: URL_,
    clientId: CLIENT_ID,
    clientType: "mobile",
    appVersion: "nsh-0.8.20",
    clientInfo: { platform: "desktop", name: "studio", osVersion: "macOS 26.1" },
    // The scripted daemon sends no compressed frames here; hosts/client-wire.test.ts reads them
    // with the native inflater on QuickJS. The reader's presence asks the daemon for `deflate`.
    createTextFrameReader: () => ({
      read: () => {
        throw new Error("No compressed frames in the wire capture");
      },
    }),
    // The app reads ~/.hoorse/local-credential fresh on every attempt (hosts/discovery.ts).
    localCredential: async () => TOKEN,
    connectTimeoutMs: 4000,
    helloTimeoutMs: 4000,
    reconnect: { enabled: true, prolongedOffline: { afterMs: 120_000, maxDelayMs: 60_000 } },
    suppressSendErrors: true,
    logger: quietLogger,
    webSocketFactory: harness.factory,
  };
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete config[key];
    else config[key] = value;
  }
  return new DaemonClient(config as unknown as DaemonClientConfig);
}

/**
 * Opens socket `index`, answers its hello with server_info, and waits for the connected
 * state. The caller starts connect() (first socket) or waits for the client's own redial.
 */
async function handshake(
  harness: Harness,
  client: DaemonClient,
  index: number,
  info: Record<string, unknown> = serverInfoPayload(),
): Promise<CapturedFrame> {
  await until(() => harness.sockets.length > index, `socket ${index} to be dialed`);
  harness.socket(index).openFromServer();
  const hello = await harness.waitFrame(
    (f) => f.socket === index && f.json?.type === "hello",
    `hello on socket ${index}`,
  );
  harness.session(index, "status", info);
  await until(() => client.isConnected, "the client to connect");
  return hello;
}

async function connectedClient(
  harness: Harness,
  overrides: Record<string, unknown> = {},
): Promise<DaemonClient> {
  const client = makeClient(harness, overrides);
  const connecting = client.connect("launch");
  const hello = await handshake(harness, client, 0);
  expect(normalize(hello.json)).toEqual(HELLO);
  await connecting;
  return client;
}

async function closeQuietly(client: DaemonClient): Promise<void> {
  await client.close().catch(() => {});
}

/** One correlated request/reply round trip, asserting the whole request frame. */
async function rpc<T>(
  harness: Harness,
  index: number,
  invoke: () => Promise<T>,
  request: Record<string, unknown>,
  responseType: string,
  responsePayload: Record<string, unknown>,
): Promise<T> {
  const from = harness.frames.length;
  const promise = invoke();
  const settled = promise.then(
    (v) => ({ v }),
    (e) => ({ e }),
  );
  const frame = await harness.waitSession(index, request.type as string, from);
  expectSessionFrame(frame, request);
  harness.session(index, responseType, { ...responsePayload, requestId: requestIdOf(frame) });
  const outcome = await settled;
  if ("e" in outcome) throw outcome.e;
  return outcome.v;
}

/** One correlated request answered with rpc_error; returns the rejection. */
async function rpcError(
  harness: Harness,
  index: number,
  invoke: () => Promise<unknown>,
  request: Record<string, unknown>,
  errorPayload: Record<string, unknown>,
): Promise<{ error: any; frame: CapturedFrame }> {
  const from = harness.frames.length;
  const settled = invoke().then(
    () => null,
    (e) => e,
  );
  const frame = await harness.waitSession(index, request.type as string, from);
  expectSessionFrame(frame, request);
  harness.session(index, "rpc_error", { ...errorPayload, requestId: requestIdOf(frame) });
  return { error: await settled, frame };
}

/** Releases an owned subscription, asserting the release frame and answering it. */
async function ownedRelease(
  harness: Harness,
  index: number,
  release: () => Promise<void>,
  subscriptionId: string,
): Promise<void> {
  const from = harness.frames.length;
  const releasing = release();
  const settled = releasing.then(
    () => null,
    (e) => e,
  );
  const frame = await harness.waitSession(index, "subscription.release.request", from);
  expectSessionFrame(frame, { type: "subscription.release.request", subscriptionId });
  harness.session(index, "subscription.release.response", {
    subscriptionId,
    requestId: requestIdOf(frame),
  });
  const error = await settled;
  if (error) throw error;
}

function tunnelStateForm(state: any): any {
  return {
    events:
      state.events.status === "failed"
        ? { status: "failed", error: { code: state.events.error.code, message: state.events.error.message } }
        : state.events,
    versionMismatch: state.versionMismatch,
  };
}

test("hello: dial, frame, server_info, connection states, getters, on('status') and close", async () => {
  const harness = new Harness();
  const client = makeClient(harness);
  const states: ConnectionState[] = [];
  const stopStates = client.subscribeConnectionStatus((state) => states.push(state));
  const statusPayloads: any[] = [];
  const stopStatus = client.on("status", (message) => statusPayloads.push(message.payload));

  expect(client.getConnectionState()).toEqual({ status: "idle" });
  expect(client.isConnected).toBe(false);
  expect(client.getLastServerInfoMessage()).toBe(null);
  expect(states).toEqual([{ status: "idle" }]);

  client.expectServerId(SERVER_ID);
  const connecting = client.connect("launch");
  await until(() => harness.sockets.length === 1, "the first dial");
  expect(harness.dials).toEqual([URL_]);
  // The websocket transport the app's factory builds marks the socket for binary frames.
  expect(harness.socket(0).binaryType).toBe("arraybuffer");

  harness.socket(0).openFromServer();
  const hello = await harness.waitFrame((f) => f.json?.type === "hello", "the hello frame");
  expect(normalize(hello.json)).toEqual(HELLO);
  expect(client.isAwaitingHello).toBe(true);
  expect(client.getConnectionState()).toEqual({ status: "connecting", attempt: 0, reason: "launch" });

  harness.session(0, "status", serverInfoPayload());
  await connecting;
  expect(client.isConnected).toBe(true);
  expect(client.isAwaitingHello).toBe(false);
  expect(client.getConnectionState()).toEqual({ status: "connected" });
  expect(client.getActiveRouteId()).toBe("default");
  expect(client.authFailureReason).toBe(null);
  expect(client.serverMismatch).toBe(false);
  expect(client.incompatibleProtocol).toBe(false);
  expect(client.lastError).toBe(null);
  expect(client.getLastServerInfoMessage()).toEqual(serverInfoPayload());
  expect(client.getLastServerInfoMessage()?.deleteMovesToTrash).toBe(true);
  expect(statusPayloads).toEqual([serverInfoPayload()]);
  expect(states).toEqual([
    { status: "idle" },
    { status: "connecting", attempt: 0, reason: "launch" },
    { status: "connected" },
  ]);

  stopStates();
  stopStatus();
  await client.close();
  expect(harness.socket(0).closes).toEqual([[1000, "Client closed"]]);
  expect(client.isConnected).toBe(false);
  expect(client.getConnectionState()).toEqual({ status: "disposed" });
  // Unsubscribed listeners hear nothing more.
  expect(states).toHaveLength(3);
  expect(statusPayloads).toHaveLength(1);
});

test("hello as a probe sends it: password auth and check, no compression offer", async () => {
  const harness = new Harness();
  // probe.ts's client: check: true, a saved password, no text-frame reader, no local
  // credential and no clientInfo (defaultClient passes none of those).
  const client = makeClient(harness, {
    password: "wire-password",
    check: true,
    localCredential: undefined,
    createTextFrameReader: undefined,
    clientInfo: undefined,
    reconnect: { enabled: false },
  });
  const connecting = client.connect("launch");
  const hello = await handshake(harness, client, 0);
  expect(normalize(hello.json)).toEqual({
    type: "hello",
    clientId: CLIENT_ID,
    clientType: "mobile",
    protocolVersion: 2,
    auth: { kind: "password", password: "wire-password" },
    appVersion: "nsh-0.8.20",
    check: true,
  });
  await connecting;
  await closeQuietly(client);
});

for (const { reason, message, code, auth } of [
  { reason: "incorrect_password", message: "Incorrect password", code: 4401, auth: "incorrect_password" },
  { reason: "password_required", message: "Password required", code: 4401, auth: "password_required" },
  { reason: "incompatible_protocol", message: "Incompatible protocol version", code: 4003, auth: null },
] as const) {
  test(`hello.rejected ${reason}: the client's flags, lastError, lastCloseCode and the connect rejection`, async () => {
    const harness = new Harness();
    const client = makeClient(harness);
    const settled = client.connect("launch").then(
      () => null,
      (e) => e,
    );
    await until(() => harness.sockets.length === 1, "the dial");
    harness.socket(0).openFromServer();
    const hello = await harness.waitFrame((f) => f.json?.type === "hello", "the hello frame");
    expect(normalize(hello.json)).toEqual(HELLO);
    harness.socket(0).messageFromServer(JSON.stringify({ type: "hello.rejected", reason, accepts: ["password"] }));
    await until(() => client.lastError === message, "the refusal to land");
    expect(client.authFailureReason).toBe(auth);
    expect(client.incompatibleProtocol).toBe(auth === null);
    expect(client.isConnected).toBe(false);

    harness.socket(0).closeFromServer(code, "");
    await until(() => client.getConnectionState().status === "disconnected", "the disconnect");
    expect(client.lastCloseCode).toBe(code);
    if (auth) {
      const error = await settled;
      expect(error instanceof DaemonAuthenticationError).toBe(true);
      expect(error.message).toBe(message);
      expect(getDaemonAuthFailureReason(error)).toBe(auth);
      expect(client.getConnectionState()).toEqual({ status: "disconnected", reason: message });
    }
    await closeQuietly(client);
    if (!auth) expect((await settled)?.name).toBe("DaemonClientClosedError");
  });
}

test("the local credential is read fresh on every attempt: a rotated token rides the reconnect hello", async () => {
  const harness = new Harness();
  let token = "token-one";
  const client = makeClient(harness, { localCredential: async () => token });
  const connecting = client.connect("launch");
  await until(() => harness.sockets.length === 1, "the dial");
  harness.socket(0).openFromServer();
  const hello1 = await harness.waitFrame((f) => f.json?.type === "hello", "the first hello");
  expect(normalize(hello1.json)).toEqual({ ...HELLO, auth: { kind: "localCredential", token: "token-one" } });
  harness.session(0, "status", serverInfoPayload());
  await connecting;
  expect(client.isConnected).toBe(true);

  // The daemon restarts and rewrites its credential file; the next dial reads it fresh.
  token = "token-two";
  const clock = fakeTime();
  try {
    harness.socket(0).closeFromServer(1006, "");
    expect(client.isConnected).toBe(false);
    clock.advance(250);
    await flushMicrotasks();
    expect(harness.sockets).toHaveLength(2);
  } finally {
    clock.restore();
  }
  const hello2 = await handshake(harness, client, 1);
  expect(normalize(hello2.json)).toEqual({ ...HELLO, auth: { kind: "localCredential", token: "token-two" } });
  expect(client.isConnected).toBe(true);
  await closeQuietly(client);
});

test("no credential and no password: the hello carries no auth", async () => {
  const harness = new Harness();
  const client = makeClient(harness, { localCredential: undefined });
  const connecting = client.connect("launch");
  const hello = await handshake(harness, client, 0);
  const expected: Record<string, unknown> = { ...HELLO };
  delete expected.auth;
  expect(normalize(hello.json)).toEqual(expected);
  await connecting;
  await closeQuietly(client);
});

test("ensureConnected(resume) verifies a connected socket with a session ping; the visibility setters send nothing", async () => {
  const harness = new Harness();
  const client = await connectedClient(harness);

  const clock = fakeTime();
  try {
    const framesBefore = harness.frames.length;
    client.setSuspendDetection(false, { verifyBeforeReconnect: true });
    client.setRouteChecksPaused(true);
    client.setSuspendDetection(true, { verifyBeforeReconnect: true });
    client.setRouteChecksPaused(false);
    clock.advance(1000);
    expect(harness.frames.length).toBe(framesBefore);
    expect(client.isConnected).toBe(true);

    client.ensureConnected({ verify: true, restartBackoff: true, resume: true, reason: "foreground", wake: {} });
    await flushMicrotasks();
    const ping = harness.frames.slice(framesBefore).find((f) => f.json?.message?.type === "ping");
    expect(ping).toBeDefined();
    expect(normalize(ping!.json)).toEqual({
      type: "session",
      message: { type: "ping", requestId: "<requestId>", clientSentAt: "<clientSentAt>" },
    });
    harness.session(0, "pong", {
      requestId: requestIdOf(ping!),
      clientSentAt: 1700000000000,
      serverReceivedAt: 1700000000001,
      serverSentAt: 1700000000002,
    });
    await flushMicrotasks();
    clock.advance(1000);
    expect(client.isConnected).toBe(true);
    expect(harness.sockets).toHaveLength(1);
  } finally {
    clock.restore();
  }
  await closeQuietly(client);
});

const SNAPSHOT = {
  model: "Mac14,2",
  cores: 10,
  uptime: 4321,
  cpu: { total: 1.5, user: 1, system: 0.5, load: [1, 2, 3] },
  memory: { used: 1000, total: 2000, wired: 300, compressed: 40 },
  disk: { used: 500, total: 1000, free: 500 },
  swap: { used: 0, total: 100 },
  groups: [
    {
      processCount: 1,
      cpu: 0.5,
      memory: 100,
      id: "group-1",
      name: "Finder",
      iconKey: ICON_KEY,
      processes: [{ pid: 1, name: "Finder", cpu: 0.5, memory: 100 }],
    },
  ],
  other: { processCount: 0, cpu: null, memory: 0, groupCount: 0 },
};

test("machine and usage calls: snapshot, list, remote snapshot, icon, OpenDesign quota", async () => {
  const harness = new Harness();
  const client = await connectedClient(harness);

  const snapshot = await rpc(
    harness,
    0,
    () => client.getMachineSnapshot("cpu"),
    { type: "machine.snapshot.request", sort: "cpu" },
    "machine.snapshot.response",
    { snapshot: SNAPSHOT },
  );
  expect(snapshot).toEqual({ kind: "snapshot", snapshot: SNAPSHOT });

  const machines = [
    { id: null, name: "This Mac", remote: null },
    { id: MACHINE_ID, name: "Studio", remote: "studio.local" },
  ];
  const list = await rpc(
    harness,
    0,
    () => client.listMachines(),
    { type: "machine.list.request" },
    "machine.list.response",
    { machines },
  );
  expect(list).toEqual({ kind: "machines", machines });

  const remote = await rpc(
    harness,
    0,
    () => client.getRemoteMachineSnapshot("studio.local", "memory"),
    { type: "machine.remote.snapshot.request", remote: "studio.local", sort: "memory" },
    "machine.remote.snapshot.response",
    { snapshot: null, reason: "That Mac is offline." },
  );
  expect(remote).toEqual({ snapshot: null, reason: "That Mac is offline." });

  const icon = await rpc(
    harness,
    0,
    () => client.getMachineIcon(ICON_LOOKUP_KEY),
    { type: "machine.icon.request", key: ICON_LOOKUP_KEY },
    "machine.icon.response",
    { png: "aGVsbG8=", retryable: true },
  );
  expect(icon).toEqual({ png: "aGVsbG8=", retryable: true });

  const quota = {
    plan: "Pro",
    observedAt: 1700000000000,
    stale: false,
    windows: [{ durationSeconds: 3600, used: 10, limit: 100, remaining: 90, resetsAt: 1700003600000 }],
  };
  const usage = await rpc(
    harness,
    0,
    () => client.getOpenDesignUsage(),
    { type: "usage.opendesign.get.request", refresh: false },
    "usage.opendesign.get.response",
    { quota },
  );
  expect(usage).toEqual({ kind: "quota", quota });
  await rpc(
    harness,
    0,
    () => client.getOpenDesignUsage({ refresh: true }),
    { type: "usage.opendesign.get.request", refresh: true },
    "usage.opendesign.get.response",
    { quota },
  );

  // The daemon git RPCs: status, per-file diff, stage, commit and sync frames and results.
  const gitStatus = await rpc(
    harness,
    0,
    () => client.getGitStatus("/work/repo"),
    { type: "git.status.request", directory: "/work/repo" },
    "git.status.response",
    {
      isRepo: true,
      branch: "main",
      detached: false,
      unborn: false,
      upstream: "origin/main",
      ahead: 1,
      behind: 0,
      operation: null,
      files: [
        {
          path: "a.ts",
          index: ".",
          worktree: "M",
          untracked: false,
          staged: false,
          additions: 2,
          deletions: 1,
          stagedAdditions: 0,
          stagedDeletions: 0,
        },
      ],
      error: null,
    },
  );
  expect(gitStatus).toMatchObject({ isRepo: true, branch: "main", ahead: 1, files: [{ path: "a.ts" }] });
  const gitDiff = await rpc(
    harness,
    0,
    () => client.getGitDiff({ directory: "/work/repo", path: "a.ts", staged: false }),
    { type: "git.diff.request", directory: "/work/repo", path: "a.ts", staged: false },
    "git.diff.response",
    { file: { path: "a.ts", status: "modified", patch: "+x", additions: 1, deletions: 0, tooLarge: false }, error: null },
  );
  expect(gitDiff.file).toMatchObject({ path: "a.ts", additions: 1 });
  const staged = await rpc(
    harness,
    0,
    () => client.stageGitPaths("/work/repo", { paths: ["a.ts"] }),
    { type: "git.stage.request", directory: "/work/repo", paths: ["a.ts"] },
    "git.stage.response",
    { error: null },
  );
  expect(staged).toEqual({ error: null });
  const committed = await rpc(
    harness,
    0,
    () => client.commitGitChanges("/work/repo", { message: "fix a" }),
    { type: "git.commit.request", directory: "/work/repo", message: "fix a" },
    "git.commit.response",
    { error: null, sha: "a".repeat(40) },
  );
  expect(committed).toEqual({ error: null, sha: "a".repeat(40) });
  const synced = await rpc(
    harness,
    0,
    () => client.syncGit("/work/repo", "push"),
    { type: "git.sync.request", directory: "/work/repo", action: "push" },
    "git.sync.response",
    { ok: true, error: null, summary: "Pushed" },
  );
  expect(synced).toEqual({ ok: true, error: null, summary: "Pushed" });

  await closeQuietly(client);
});

test("rpc_error kinds: a refused usage read and an unknown_schema machine snapshot", async () => {
  const harness = new Harness();
  const client = await connectedClient(harness);

  const refused = await rpcError(
    harness,
    0,
    () => client.getOpenDesignUsage(),
    { type: "usage.opendesign.get.request", refresh: false },
    { requestType: "usage.opendesign.get.request", error: "OpenDesign usage unavailable", code: "opendesign_unavailable" },
  );
  expect(refused.error.name).toBe("DaemonRpcError");
  expect(refused.error.message).toBe(
    "OpenDesign usage unavailable requestType=usage.opendesign.get.request code=opendesign_unavailable",
  );
  expect(refused.error.code).toBe("opendesign_unavailable");
  expect(refused.error.requestType).toBe("usage.opendesign.get.request");
  expect(refused.error.userMessage).toBe("OpenDesign usage unavailable");
  expect(refused.error.requestId).toBe(requestIdOf(refused.frame));

  // An older daemon answers an unknown request type with unknown_schema; the
  // client throws it (no "upgrade" reply), so consumers take the read-failure path.
  const refusedSnapshot = await rpcError(
    harness,
    0,
    () => client.getMachineSnapshot("memory"),
    { type: "machine.snapshot.request", sort: "memory" },
    { requestType: "machine.snapshot.request", error: "Unknown request type: machine.snapshot.request", code: "unknown_schema" },
  );
  expect(refusedSnapshot.error.name).toBe("DaemonRpcError");
  expect(refusedSnapshot.error.code).toBe("unknown_schema");
  expect(refusedSnapshot.error.requestType).toBe("machine.snapshot.request");

  await closeQuietly(client);
});

test("daemon calls: status, restart (and its rpc_error), the OpenCode service, logs, and service.changed", async () => {
  const harness = new Harness();
  const client = await connectedClient(harness);

  const statusReply = {
    serverId: SERVER_ID,
    version: "0.8.19",
    pid: 3737,
    nodePath: "/usr/local/bin/node",
    startedAt: "2026-01-01T00:00:00.000Z",
    listen: "127.0.0.1:3737",
    passwordRequired: false,
    addresses: [{ address: "127.0.0.1", port: 3737, kind: "loopback", interface: "lo0" }],
  };
  const status = await rpc(
    harness,
    0,
    () => client.getDaemonStatus(),
    { type: "daemon.get_status.request" },
    "daemon.get_status.response",
    statusReply,
  );
  expect(normalize(status)).toEqual({ ...statusReply, requestId: "<requestId>" });

  // restartServer is answered with a status message, correlated by requestId in its payload.
  const restarted = await (async () => {
    const from = harness.frames.length;
    const promise = client.restartServer("wire restart");
    const frame = await harness.waitSession(0, "restart_server_request", from);
    expectSessionFrame(frame, { type: "restart_server_request", reason: "wire restart" });
    harness.session(0, "status", {
      status: "restart_requested",
      clientId: CLIENT_ID,
      reason: "wire restart",
      requestId: requestIdOf(frame),
    });
    return promise;
  })();
  expect(normalize(restarted)).toEqual({
    status: "restart_requested",
    clientId: CLIENT_ID,
    reason: "wire restart",
    requestId: "<requestId>",
  });

  const restartRefused = await rpcError(
    harness,
    0,
    () => client.restartServer(),
    { type: "restart_server_request" },
    { requestType: "restart_server_request", error: "Restart was refused", code: "refused" },
  );
  expect(restartRefused.error.name).toBe("DaemonRpcError");
  expect(restartRefused.error.userMessage).toBe("Restart was refused");

  const entry = {
    id: "entry-1",
    level: "error",
    source: "daemon",
    message: "Wire daemon failed",
    stack: null,
    count: 2,
    firstSeenAt: "2026-01-01T00:00:00.000Z",
    lastSeenAt: "2026-01-01T00:00:01.000Z",
    contexts: [{ at: "2026-01-01T00:00:00.000Z", fields: { route: "primary" } }],
  };
  const logs = await rpc(
    harness,
    0,
    () => client.listDaemonLogs(),
    { type: "daemon.logs.list.request" },
    "daemon.logs.list.response",
    { daemon: { entries: [entry], refused: 0, bytes: 4096, maxBytes: 1048576 }, clients: [] },
  );
  expect(normalize(logs)).toEqual({
    daemon: { entries: [entry], refused: 0, bytes: 4096, maxBytes: 1048576 },
    clients: [],
    requestId: "<requestId>",
  });

  const deleted = await rpc(
    harness,
    0,
    () => client.deleteDaemonLogs({ log: { kind: "daemon" }, ids: ["entry-1"] }),
    { type: "daemon.logs.delete.request", log: { kind: "daemon" }, ids: ["entry-1"] },
    "daemon.logs.delete.response",
    { deleted: ["entry-1"] },
  );
  expect(deleted).toEqual(["entry-1"]);

  const cleared = await rpc(
    harness,
    0,
    () => client.clearDaemonLogs({ log: { kind: "daemon" } }),
    { type: "daemon.logs.clear.request", log: { kind: "daemon" } },
    "daemon.logs.clear.response",
    {},
  );
  expect(cleared).toBeUndefined();

  await closeQuietly(client);
});

test("push tokens", async () => {
  const harness = new Harness();
  const client = await connectedClient(harness);

  // registerPushToken is fire-and-forget: one frame, no reply.
  const from = harness.frames.length;
  client.registerPushToken("expo-token-1");
  const registered = await harness.waitSession(0, "register_push_token", from);
  // Fire-and-forget: this frame carries no requestId.
  expect(normalize(registered.json)).toEqual({
    type: "session",
    message: { type: "register_push_token", token: "expo-token-1" },
  });
  // The Board's alerts flag (board-alerts.ts), when the app gives it.
  const withAlerts = harness.frames.length;
  client.registerPushToken("expo-token-1", { boardAlerts: true });
  const alerts = await harness.waitSession(0, "register_push_token", withAlerts);
  expect(normalize(alerts.json)).toEqual({
    type: "session",
    message: { type: "register_push_token", token: "expo-token-1", boardAlerts: true },
  });

  const unregistered = await rpc(
    harness,
    0,
    () => client.unregisterPushToken("expo-token-1"),
    { type: "push.unregister.request", token: "expo-token-1" },
    "push.unregister.response",
    {},
  );
  expect(unregistered).toBeUndefined();

  await closeQuietly(client);
});

test("files: list, read over binary frames, create a directory, suggestions and a download token", async () => {
  const harness = new Harness();
  const client = await connectedClient(harness);

  const entries = [
    { name: "a.txt", path: "/repo/src/a.txt", kind: "file", size: 10, modifiedAt: "2026-01-01T00:00:00.000Z" },
    { name: "sub", path: "/repo/src/sub", kind: "directory", size: 0, modifiedAt: "2026-01-01T00:00:00.000Z" },
  ];
  const listing = await rpc(
    harness,
    0,
    () => client.listDirectory("/repo", "src"),
    { type: "file_explorer_request", cwd: "/repo", path: "src", mode: "list" },
    "file_explorer_response",
    {
      cwd: "/repo",
      path: "src",
      mode: "list",
      directory: { path: "/repo/src", entries },
      file: null,
      error: null,
    },
  );
  expect(listing).toEqual({ path: "/repo/src", entries });

  // A file read completes from the binary transfer; no JSON file payload follows it.
  const read = await (async () => {
    const from = harness.frames.length;
    const promise = client.readFile("/repo", "src/a.txt", undefined, 1024);
    const frame = await harness.waitSession(0, "file_explorer_request", from);
    expectSessionFrame(frame, {
      type: "file_explorer_request",
      cwd: "/repo",
      path: "src/a.txt",
      mode: "file",
      acceptBinary: true,
      maxBytes: 1024,
    });
    const requestId = requestIdOf(frame);
    const content = new TextEncoder().encode("hello file");
    harness.socket(0).messageFromServer(
      encodeFileTransferFrame({
        opcode: FileTransferOpcode.FileBegin,
        requestId,
        metadata: {
          mime: "text/plain",
          size: content.byteLength,
          encoding: "utf-8",
          modifiedAt: "2026-01-01T00:00:00.000Z",
          revision: "rev-1",
          fileName: "a.txt",
        },
      }),
    );
    harness.socket(0).messageFromServer(
      encodeFileTransferFrame({ opcode: FileTransferOpcode.FileChunk, requestId, payload: content }),
    );
    harness.socket(0).messageFromServer(encodeFileTransferFrame({ opcode: FileTransferOpcode.FileEnd, requestId }));
    return promise;
  })();
  expect([...read.bytes]).toEqual([...new TextEncoder().encode("hello file")]);
  expect({ ...read, bytes: undefined }).toEqual({
    bytes: undefined,
    mime: "text/plain",
    size: 10,
    path: "src/a.txt",
    kind: "text",
    modifiedAt: "2026-01-01T00:00:00.000Z",
    revision: "rev-1",
  });

  const created = await rpc(
    harness,
    0,
    () => client.createDirectory({ cwd: "/repo", parentPath: ".", name: "new-folder" }),
    { type: "fs.entry.create.request", cwd: "/repo", parentPath: ".", name: "new-folder", kind: "directory" },
    "fs.entry.create.response",
    { cwd: "/repo", parentPath: ".", path: "/repo/new-folder", success: true, error: null },
  );
  expect(normalize(created)).toEqual({
    cwd: "/repo",
    parentPath: ".",
    path: "/repo/new-folder",
    success: true,
    error: null,
    requestId: "<requestId>",
  });

  const deleted = await rpc(
    harness,
    0,
    () => client.deleteEntry({ cwd: "/repo", path: "old.txt" }),
    { type: "fs.entry.delete.request", cwd: "/repo", path: "old.txt" },
    "fs.entry.delete.response",
    { cwd: "/repo", path: "old.txt", success: true, error: null },
  );
  expect(normalize(deleted)).toEqual({
    cwd: "/repo",
    path: "old.txt",
    success: true,
    error: null,
    requestId: "<requestId>",
  });

  const suggestions = await rpc(
    harness,
    0,
    () =>
      client.getDirectorySuggestions({
        query: "a.t",
        cwd: "/repo",
        limit: 20,
        includeFiles: true,
        includeDirectories: true,
        matchMode: "suffix",
      }),
    {
      type: "directory_suggestions_request",
      query: "a.t",
      cwd: "/repo",
      includeFiles: true,
      includeDirectories: true,
      matchMode: "suffix",
      limit: 20,
    },
    "directory_suggestions_response",
    { directories: ["/repo/src"], entries: [{ path: "/repo/src/a.txt", kind: "file" }], error: null },
  );
  expect(normalize(suggestions)).toEqual({
    directories: ["/repo/src"],
    entries: [{ path: "/repo/src/a.txt", kind: "file" }],
    error: null,
    requestId: "<requestId>",
  });

  const token = await rpc(
    harness,
    0,
    () => client.requestDownloadToken("/repo", "src/a.txt"),
    { type: "file_download_token_request", cwd: "/repo", path: "src/a.txt" },
    "file_download_token_response",
    {
      cwd: "/repo",
      path: "src/a.txt",
      token: "tok-1",
      fileName: "a.txt",
      mimeType: "text/plain",
      size: 10,
      error: null,
    },
  );
  expect(normalize(token)).toEqual({
    cwd: "/repo",
    path: "src/a.txt",
    token: "tok-1",
    fileName: "a.txt",
    mimeType: "text/plain",
    size: 10,
    error: null,
    requestId: "<requestId>",
  });

  await closeQuietly(client);
});

test("subscribeFile: the initial version is returned, updates arrive, unsubscribe releases", async () => {
  const harness = new Harness();
  const client = await connectedClient(harness);

  const v1 = {
    status: "ready",
    cwd: "/repo",
    path: "src/a.txt",
    size: 10,
    modifiedAt: "2026-01-01T00:00:00.000Z",
    revision: "rev-1",
    kind: "text",
    mimeType: "text/plain",
  };
  const v2 = { ...v1, size: 11, modifiedAt: "2026-01-01T00:01:00.000Z", revision: "rev-2" };
  const updates: any[] = [];
  const from = harness.frames.length;
  const subscribing = client.subscribeFile({ cwd: "/repo", path: "src/a.txt" }, (version) => updates.push(version));
  const frame = await harness.waitSession(0, "fs.file.subscribe.request", from);
  expectSessionFrame(frame, { type: "fs.file.subscribe.request", cwd: "/repo", path: "src/a.txt" });
  harness.session(0, "fs.file.subscribe.response", {
    subscriptionId: "sub-file-1",
    initial: v1,
    requestId: requestIdOf(frame),
  });
  const subscription = await subscribing;
  expect(subscription.initial).toEqual(v1);
  expect(typeof subscription.unsubscribe).toBe("function");
  expect(updates).toEqual([]);

  harness.session(0, "fs.file.update", { subscriptionId: "sub-file-1", version: v2 });
  expect(updates).toEqual([v2]);

  await ownedRelease(harness, 0, () => subscription.unsubscribe(), "sub-file-1");
  await closeQuietly(client);
});

test("uploadFile as the app calls it: default modifiedAt pinned by the fake clock, every chunk of a 300 KiB file", async () => {
  const harness = new Harness();
  const client = await connectedClient(harness);

  // transport.ts passes only { fileName, mimeType, bytes } (host-store.ts uploads attachments
  // over 256 KiB this way), so modifiedAt is the client's new Date().toISOString() default.
  const bytes = new Uint8Array(300 * 1024);
  let state = 0x12345678;
  for (let i = 0; i < bytes.byteLength; i++) {
    state = (state * 1664525 + 1013904223) >>> 0;
    bytes[i] = (state >>> 24) & 0xff;
  }

  const clock = fakeTime({ baseDate: Date.parse("2025-01-01T00:00:00.000Z"), patchDate: true });
  try {
    const from = harness.frames.length;
    const settled = client
      .uploadFile({ fileName: "big.bin", mimeType: "application/octet-stream", bytes })
      .then(
        (v) => ({ v }),
        (e) => ({ e }),
      );
    // The upload loop waits a macrotask (setTimeout 0) before each chunk; drive it by hand.
    for (let i = 0; i < 8; i++) {
      await flushMicrotasks();
      clock.advance(0);
    }
    await flushMicrotasks();

    const sent = harness.frames.slice(from);
    const request = sent.find((f) => f.json?.message?.type === "file.upload.request");
    expect(request).toBeDefined();
    expectSessionFrame(request!, {
      type: "file.upload.request",
      fileName: "big.bin",
      mimeType: "application/octet-stream",
      size: bytes.byteLength,
      modifiedAt: "2025-01-01T00:00:00.000Z",
    });
    const binary = sent.filter((f) => f.kind === "binary");
    expect(binary).toHaveLength(5);
    expect(decodeBinary(binary[0]!)).toEqual({
      binary: "file-begin",
      opcode: FileTransferOpcode.FileBegin,
      requestId: "<requestId>",
      metadata: {
        mime: "application/octet-stream",
        size: bytes.byteLength,
        encoding: "binary",
        modifiedAt: "2025-01-01T00:00:00.000Z",
        fileName: "big.bin",
      },
    });
    const chunkSizes = [128 * 1024, 128 * 1024, bytes.byteLength - 256 * 1024];
    let offset = 0;
    for (let c = 0; c < chunkSizes.length; c++) {
      const frame = binary[1 + c]!;
      const decoded = decodeBinary(frame);
      expect(decoded.binary).toBe("file-chunk");
      expect(decoded.opcode).toBe(FileTransferOpcode.FileChunk);
      expect(decoded.requestId).toBe("<requestId>");
      expect(decoded.payload).toHaveLength(chunkSizes[c]!);
      // Every byte lands at its offset: the captured payload equals the source slice.
      const payload: number[] = decoded.payload;
      let mismatches = 0;
      for (let i = 0; i < payload.length; i++) if (payload[i] !== bytes[offset + i]) mismatches++;
      expect(mismatches).toBe(0);
      const idLength = frame.bytes![1]!;
      expect(new TextDecoder().decode(frame.bytes!.subarray(2, 2 + idLength))).toBe(requestIdOf(request!));
      offset += chunkSizes[c]!;
    }
    expect(offset).toBe(bytes.byteLength);
    expect(decodeBinary(binary[4]!)).toEqual({
      binary: "file-end",
      opcode: FileTransferOpcode.FileEnd,
      requestId: "<requestId>",
    });

    harness.session(0, "file.upload.response", {
      requestId: requestIdOf(request!),
      file: {
        type: "uploaded_file",
        id: "up-big",
        fileName: "big.bin",
        mimeType: "application/octet-stream",
        size: bytes.byteLength,
        path: "/repo/.uploads/big.bin",
      },
      error: null,
    });
    const outcome = await settled;
    if ("e" in outcome) throw outcome.e;
    expect(normalize(outcome.v)).toEqual({
      requestId: "<requestId>",
      file: {
        type: "uploaded_file",
        id: "up-big",
        fileName: "big.bin",
        mimeType: "application/octet-stream",
        size: bytes.byteLength,
        path: "/repo/.uploads/big.bin",
      },
      error: null,
    });
  } finally {
    clock.restore();
  }
  await closeQuietly(client);
});

test("opencode.events: subscribe, a batch, a resumed demand change, and release to empty demand", async () => {
  const harness = new Harness();
  const client = await connectedClient(harness);

  const states: any[] = [];
  const stopStates = client.opencode.subscribeState((state) => states.push(tunnelStateForm(state)));
  const frames: any[] = [];
  const demand1 = { discovery: true, folders: ["/repo"], sessions: ["ses_1"] };
  const handle = client.opencode.events(demand1, (frame) => frames.push(frame), { resumable: true });

  const subscribeFrame = await harness.waitSession(0, "opencode.events.subscribe.request");
  expectSessionFrame(subscribeFrame, { type: "opencode.events.subscribe.request", ...demand1 });
  const stream1 = {
    cursor: { epoch: "epoch-oc-1", lastEventId: 0 },
    startedAt: 1700000000000,
    serverTime: 1700000001000,
  };
  harness.session(0, "opencode.events.subscribe.response", {
    requestId: requestIdOf(subscribeFrame),
    subscriptionId: "sub-oc-1",
    epoch: "epoch-oc-1",
    error: null,
    replayed: false,
    replayedEvents: 0,
    stream: stream1,
  });
  await until(() => frames.length === 1, "the reset frame");
  expect(frames).toEqual([{ type: "reset", generation: 1, reason: "reconnect", stream: stream1 }]);
  expect(client.opencode.getState()).toEqual({
    events: { status: "live", subscriptionId: "sub-oc-1", epoch: "epoch-oc-1" },
    versionMismatch: null,
  });

  harness.session(0, "opencode.event", {
    subscriptionId: "sub-oc-1",
    epoch: "epoch-oc-1",
    events: [
      { type: "session.created", data: { sessionID: "ses_2" } },
      { type: "session.execution.started", data: { sessionID: "ses_1" } },
    ],
    cursor: { epoch: "epoch-oc-1", lastEventId: 2 },
  });
  expect(frames).toEqual([
    { type: "reset", generation: 1, reason: "reconnect", stream: stream1 },
    { type: "event", generation: 1, event: { type: "session.created", data: { sessionID: "ses_2" } } },
    { type: "event", generation: 1, event: { type: "session.execution.started", data: { sessionID: "ses_1" } } },
  ]);

  // Widening the demand resumes from the last cursor, replaying only the kept demand.
  const widenFrom = harness.frames.length;
  handle.update({ discovery: true, folders: ["/repo"], sessions: ["ses_1", "ses_2"] });
  const widenFrame = await harness.waitSession(0, "opencode.events.subscribe.request", widenFrom);
  expectSessionFrame(widenFrame, {
    type: "opencode.events.subscribe.request",
    discovery: true,
    folders: ["/repo"],
    sessions: ["ses_1", "ses_2"],
    resume: { epoch: "epoch-oc-1", lastEventId: 2 },
    replayDemand: { discovery: true, folders: ["/repo"], sessions: ["ses_1"] },
  });
  const stream2 = {
    cursor: { epoch: "epoch-oc-1", lastEventId: 3 },
    startedAt: 1700000000000,
    serverTime: 1700000002000,
  };
  harness.session(0, "opencode.events.subscribe.response", {
    requestId: requestIdOf(widenFrame),
    subscriptionId: "sub-oc-1",
    epoch: "epoch-oc-1",
    error: null,
    replayed: true,
    replayedEvents: 1,
    stream: stream2,
  });
  await until(() => frames.length === 4, "the resumed frame");
  expect(frames[3]).toEqual({
    type: "resumed",
    generation: 2,
    added: { discovery: false, folders: [], sessions: ["ses_2"] },
  });
  harness.session(0, "opencode.event", {
    subscriptionId: "sub-oc-1",
    epoch: "epoch-oc-1",
    events: [{ type: "session.created", data: { sessionID: "ses_2" } }],
    cursor: { epoch: "epoch-oc-1", lastEventId: 3 },
  });
  expect(frames).toHaveLength(5);
  expect(frames[4]).toEqual({
    type: "event",
    generation: 2,
    event: { type: "session.created", data: { sessionID: "ses_2" } },
  });

  const releaseFrom = harness.frames.length;
  handle.release();
  const emptyFrame = await harness.waitSession(0, "opencode.events.subscribe.request", releaseFrom);
  expectSessionFrame(emptyFrame, {
    type: "opencode.events.subscribe.request",
    discovery: false,
    folders: [],
    sessions: [],
  });
  harness.session(0, "opencode.events.subscribe.response", {
    requestId: requestIdOf(emptyFrame),
    subscriptionId: null,
    epoch: null,
    error: null,
  });
  await until(() => client.opencode.getState().events.status === "idle", "the tunnel to go idle");
  expect(states).toEqual([
    { events: { status: "idle" }, versionMismatch: null },
    { events: { status: "subscribing" }, versionMismatch: null },
    { events: { status: "live", subscriptionId: "sub-oc-1", epoch: "epoch-oc-1" }, versionMismatch: null },
    { events: { status: "subscribing" }, versionMismatch: null },
    { events: { status: "live", subscriptionId: "sub-oc-1", epoch: "epoch-oc-1" }, versionMismatch: null },
    { events: { status: "idle" }, versionMismatch: null },
  ]);
  stopStates();
  await closeQuietly(client);
});

