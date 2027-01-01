// A global WebSocket that a test drives, for the real DaemonClient over no network.
import { useNativeConnect } from "../hosts/websocket";

type Listener = (event: unknown) => void;

/** A scripted global WebSocket at the shape createWebSocketTransportFactory drives. */
export class ScriptedSocket {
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

/** Patches globalThis.WebSocket so each dialled socket is a ScriptedSocket; restore() undoes it. */
export function scriptedWebSockets() {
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
