// The local host through the public path: createCore() over the real HostConnection, the local daemon
// found from its pid file (read through setDaemonFileReader), and a scripted global WebSocket that the
// test opens and answers the hello on, as probe-client.test.ts does.
//   nsh test -j 1 src/core/hosts/local-host.test.ts
import { until } from "../fixtures/test-helpers";
import { Storage } from "nsh";
import { expect, test } from "nsh/test";
import os from "os";
import { createCore } from "../core";
import { discoverLocalDaemon, setDaemonFileReader, setLocalDaemonHome } from "./discovery";
import { useNativeConnect } from "./websocket";

type Listener = (event: unknown) => void;

/** A global WebSocket the test drives: `open()` is the handshake, `reply()` a frame from the daemon. */
class ScriptedSocket {
  readyState = 0;
  binaryType: string | undefined;
  bufferedAmount = 0;
  readonly sent: string[] = [];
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
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.fire("close", { code: code ?? 1000, reason: reason ?? "" });
  }
  open() {
    this.readyState = 1;
    this.fire("open", {});
  }
  reply(message: unknown) {
    this.fire("message", { data: JSON.stringify(message) });
  }
  private fire(type: string, event: unknown) {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener(event);
  }
}

/** Patches globalThis.WebSocket so each dialled socket is a ScriptedSocket; restore() undoes it. */
function scriptedWebSockets() {
  const sockets: ScriptedSocket[] = [];
  const globals = globalThis as unknown as { WebSocket?: unknown };
  const saved = globals.WebSocket;
  globals.WebSocket = class extends ScriptedSocket {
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

/** Waits until the local host's name is saved on this device: its appearance in Storage. */
async function untilNameSaved(name: string) {
  const start = Date.now();
  while (!((await Storage.getItem("core.hostAppearance.v1")) ?? "").includes(`"label":"${name}"`)) {
    if (Date.now() - start > 3000) throw new Error(`timed out waiting for ${name} to be saved`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** Opens the dialled socket and answers its hello with the daemon's server_info (probe-client.test.ts). */
async function answerHello(socket: ScriptedSocket, serverId: string, hostname?: string) {
  socket.open();
  await until(() => socket.sent.some((frame) => frame.includes('"type":"hello"')), "the hello");
  const payload = { status: "server_info", serverId, ...(hostname ? { hostname } : {}), version: "0.8.19", permissions: ["daemon.read"] };
  socket.reply({ type: "session", message: { type: "status", payload } });
}

/** The daemon's home: a pid file as the daemon writes it when it starts, and no other file. */
const HOME = "/hoorse-home";

function daemonHome(pid: Record<string, unknown>) {
  setLocalDaemonHome(HOME);
  setDaemonFileReader(async (path) => (path === `${HOME}/hoorse.pid` ? JSON.stringify(pid) : undefined));
}

function forgetDaemonHome() {
  setDaemonFileReader(null);
  setLocalDaemonHome(null);
}

test("the beta's first dial uses its own PID file and never falls back to production's socket", async () => {
  const reads: string[] = [];
  let listen = "127.0.0.1:3737";
  setDaemonFileReader(async (path) => {
    reads.push(path);
    return JSON.stringify({ listen, serverId: "srv_beta" });
  });
  try {
    expect(await discoverLocalDaemon(undefined, "beta")).toEqual({
      listen: "127.0.0.1:3738",
      url: "ws://127.0.0.1:3738/ws",
      source: "default",
    });
    expect(reads).toEqual([`${os.homedir()}/.hoorse-beta/hoorse.pid`]);
    listen = "127.0.0.1:3738";
    expect(await discoverLocalDaemon(undefined, "beta")).toMatchObject({
      source: "pid",
      serverId: "srv_beta",
      url: "ws://127.0.0.1:3738/ws",
    });
  } finally {
    forgetDaemonHome();
  }
});

test("connecting names the local host by the hostname its daemon reports, saved, so a restart keeps it", async () => {
  await Storage.clear();
  daemonHome({ listen: "127.0.0.1:3737", serverId: "srv_local", pid: 4242 });
  const sockets = scriptedWebSockets();
  try {
    const core = createCore();
    try {
      const local = core.host("local")!;
      await until(() => sockets.sockets.length > 0, "the local daemon dialled");
      await answerHello(sockets.sockets[0]!, "srv_local", "studio");
      await until(() => local.connected(), "the local host connected");
      expect(local.name()).toBe("studio");
      await untilNameSaved("studio");
    } finally {
      core.dispose();
    }
    // A restart on the same Storage that doesn't connect: the name saved on connect is still there.
    const restarted = createCore({ autoConnect: false });
    try {
      await until(() => restarted.host("local")!.name() === "studio", "the saved local name");
      expect(restarted.host("local")!.connected()).toBe(false);
    } finally {
      restarted.dispose();
    }
  } finally {
    sockets.restore();
    forgetDaemonHome();
    await Storage.clear();
  }
});

test("before its first connect, the local host reads the hostname in its pid file, saved as nothing", async () => {
  await Storage.clear();
  daemonHome({ listen: "127.0.0.1:3737", serverId: "srv_local", hostname: "studio", pid: 4242 });
  const sockets = scriptedWebSockets();
  try {
    const core = createCore();
    try {
      const local = core.host("local")!;
      // Discovery reads the pid file before the socket is dialled; the daemon never answers, so it never connects.
      await until(() => local.name() === "studio", "the pid file's hostname");
      expect(local.connected()).toBe(false);
      expect(local.entry().label).toBe("");
      expect((await Storage.getItem("core.hostAppearance.v1")) ?? "").not.toContain("studio");
    } finally {
      core.dispose();
    }
  } finally {
    sockets.restore();
    forgetDaemonHome();
    await Storage.clear();
  }
});

/** A `websocket.connect` connection the test feeds: `push` a frame from the daemon, `sent` what the app wrote. */
function scriptedConnection() {
  const inbox: string[] = [];
  let waiting: ((frame: string) => void) | null = null;
  const sent: string[] = [];
  return {
    sent,
    push(message: unknown) {
      const frame = JSON.stringify(message);
      if (waiting) {
        const wake = waiting;
        waiting = null;
        wake(frame);
      } else inbox.push(frame);
    },
    connection: {
      closeCode: null,
      closeReason: null,
      read: () => (inbox.length > 0 ? Promise.resolve(inbox.shift()!) : new Promise<string>((resolve) => (waiting = resolve))),
      write: async (data: string | Uint8Array) => {
        sent.push(String(data));
      },
      close: async () => {},
    },
  };
}

test("the local host dials through websocket.connect on a native host, and answers its hello there", async () => {
  daemonHome({ listen: "127.0.0.1:9000", serverId: "srv_local", pid: 4242 });
  const daemon = scriptedConnection();
  const dialed: { url: string; headers: Record<string, string> }[] = [];
  useNativeConnect(async (url, { headers }) => {
    dialed.push({ url, headers });
    return daemon.connection;
  });
  const core = createCore({ persist: false });
  try {
    const local = core.host("local")!;
    await until(() => dialed.length > 0, "the local daemon dialled");
    expect(dialed).toEqual([{ url: "ws://127.0.0.1:9000/ws", headers: {} }]);
    await until(() => daemon.sent.some((frame) => frame.includes('"type":"hello"')), "the hello");
    const payload = { status: "server_info", serverId: "srv_local", hostname: "studio", version: "0.8.19", permissions: ["daemon.read"] };
    daemon.push({ type: "session", message: { type: "status", payload } });
    await until(() => local.connected(), "the local host connected");
    expect(local.activeConnection()).toEqual({ type: "directTcp", endpoint: "127.0.0.1:9000", display: "127.0.0.1:9000" });
  } finally {
    core.dispose();
    useNativeConnect(undefined);
    forgetDaemonHome();
  }
});
