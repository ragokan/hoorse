import { describe, expect, test } from "bun:test";

import {
  buildDaemonWebSocketUrl,
  parseConnectionUri,
  serializeConnectionUri,
  serializeConnectionUriForStorage,
} from "./daemon-endpoints.js";

describe("connection URI parsing", () => {
  test.each([
    [
      "a tcp host and port",
      "tcp://localhost:3737",
      { host: "localhost", port: 3737, isIpv6: false, useTls: false },
    ],
    [
      "an SSL-enabled tcp host and port",
      "tcp://example.com:443?ssl=true",
      { host: "example.com", port: 443, isIpv6: false, useTls: true },
    ],
    [
      "an IPv6 host",
      "tcp://[::1]:3737?ssl=true",
      { host: "::1", port: 3737, isIpv6: true, useTls: true },
    ],
  ])("round-trips %s", (_name, uri, expected) => {
    const parsed = parseConnectionUri(uri);

    expect(parsed).toEqual(expected);
    expect(serializeConnectionUri(parsed)).toBe(uri);
  });

  test("rejects a missing port", () => {
    expect(() => parseConnectionUri("tcp://localhost")).toThrow("Connection URI port is required");
  });

  test("rejects an invalid scheme", () => {
    expect(() => parseConnectionUri("http://localhost:3737")).toThrow(
      "Connection URI protocol must be tcp:",
    );
  });

  test("parses password without including it in the public serializer", () => {
    const parsed = parseConnectionUri("tcp://localhost:3737?ssl=true&password=secret");

    expect(parsed).toEqual({
      host: "localhost",
      port: 3737,
      isIpv6: false,
      useTls: true,
      password: "secret",
    });
    expect(serializeConnectionUri(parsed)).toBe("tcp://localhost:3737?ssl=true");
    expect(serializeConnectionUriForStorage(parsed)).toBe(
      "tcp://localhost:3737?ssl=true&password=secret",
    );
  });

  test("rejects userinfo passwords", () => {
    expect(() => parseConnectionUri("tcp://:secret@localhost:3737?ssl=true")).toThrow(
      "Connection URI userinfo is not supported",
    );
  });
});

describe("daemon websocket URLs", () => {
  test("uses ws for port 443 when TLS is disabled", () => {
    expect(buildDaemonWebSocketUrl("example.com:443", { useTls: false })).toBe(
      "ws://example.com:443/ws",
    );
  });

  test("uses wss for non-443 ports when TLS is enabled", () => {
    expect(buildDaemonWebSocketUrl("example.com:3737", { useTls: true })).toBe(
      "wss://example.com:3737/ws",
    );
  });
});
