// The QuickJS runtime has no header-capable WebSocket and decodes with TextDecoder, not Buffer.
import { describe, expect, test } from "nsh/test";
import { decodeMessageData } from "../daemon-client-transport.js";
import { defaultWebSocketFactory } from "../daemon-client-websocket-transport";

interface Dial {
  url: string;
  args: unknown[];
}

class FakeWebSocket {
  static dials: Dial[] = [];
  readyState = 0;
  binaryType: string | undefined;
  bufferedAmount = 0;
  constructor(...args: unknown[]) {
    FakeWebSocket.dials.push({ url: String(args[0]), args });
  }
  send() {}
  close() {}
  addEventListener() {}
  removeEventListener() {}
}

type Globals = Record<string, unknown>;

/** Runs run on a headerless runtime: no Bun, no ReactNative navigator, a recording WebSocket. */
function onHeaderlessRuntime<T>(run: () => T): T {
  FakeWebSocket.dials = [];
  const globals = globalThis as Globals;
  const saved = { Bun: globals.Bun, navigator: globals.navigator, WebSocket: globals.WebSocket };
  const restore = (key: string, value: unknown) => {
    if (value === undefined) delete globals[key];
    else globals[key] = value;
  };
  globals.Bun = undefined;
  globals.navigator = undefined;
  globals.WebSocket = FakeWebSocket;
  try {
    return run();
  } finally {
    restore("Bun", saved.Bun);
    restore("navigator", saved.navigator);
    restore("WebSocket", saved.WebSocket);
  }
}

const URL_ = "wss://hoorse.example.com/ws/e2ee";

describe("defaultWebSocketFactory on a headerless runtime", () => {
  test("throws its exact message for non-empty headers, before constructing any socket", () => {
    onHeaderlessRuntime(() => {
      let thrown: unknown = null;
      try {
        defaultWebSocketFactory(URL_, { headers: { "CF-Access-Client-Id": "id.access" } });
      } catch (error) {
        thrown = error;
      }
      expect(thrown instanceof Error).toBe(true);
      expect((thrown as Error).message).toBe("This runtime's WebSocket cannot send route headers");
      expect(FakeWebSocket.dials).toEqual([]);
    });
  });

  test("works without headers: one socket, constructed with the url alone", () => {
    onHeaderlessRuntime(() => {
      const socket = defaultWebSocketFactory(URL_);
      expect(socket instanceof FakeWebSocket).toBe(true);
      expect(FakeWebSocket.dials).toEqual([{ url: URL_, args: [URL_] }]);
    });
  });

  test("empty headers are no headers: still the url alone", () => {
    onHeaderlessRuntime(() => {
      defaultWebSocketFactory(URL_, { headers: {} });
      expect(FakeWebSocket.dials).toEqual([{ url: URL_, args: [URL_] }]);
    });
  });

  test("protocols without headers are forwarded as the second argument", () => {
    onHeaderlessRuntime(() => {
      defaultWebSocketFactory(URL_, { protocols: ["hoorse.bearer.x"] });
      expect(FakeWebSocket.dials).toEqual([{ url: URL_, args: [URL_, ["hoorse.bearer.x"]] }]);
    });
  });

  test("a missing WebSocket global throws before any header decision", () => {
    const globals = globalThis as Globals;
    const saved = globals.WebSocket;
    const savedBun = globals.Bun;
    const savedNavigator = globals.navigator;
    globals.Bun = undefined;
    globals.navigator = undefined;
    delete globals.WebSocket;
    try {
      let thrown: unknown = null;
      try {
        defaultWebSocketFactory(URL_, { headers: { "CF-Access-Client-Id": "id.access" } });
      } catch (error) {
        thrown = error;
      }
      expect((thrown as Error | null)?.message).toBe("WebSocket is not available in this runtime");
    } finally {
      if (savedBun === undefined) delete globals.Bun;
      else globals.Bun = savedBun;
      if (savedNavigator === undefined) delete globals.navigator;
      else globals.navigator = savedNavigator;
      if (saved === undefined) delete globals.WebSocket;
      else globals.WebSocket = saved;
    }
  });
});

test("decodeMessageData keeps a leading byte-order mark and replaces invalid UTF-8 as Buffer did", () => {
  const bom = new Uint8Array([0xef, 0xbb, 0xbf, 0x7b, 0x7d]);
  expect(decodeMessageData(bom)).toBe("\uFEFF{}");
  expect(decodeMessageData(bom.buffer)).toBe("\uFEFF{}");
  const invalid = new Uint8Array([0x80, 0x41, 0xe2, 0x82]);
  expect(decodeMessageData(invalid)).toBe("\uFFFDA\uFFFD");
  expect(decodeMessageData(invalid.buffer)).toBe("\uFFFDA\uFFFD");
});
