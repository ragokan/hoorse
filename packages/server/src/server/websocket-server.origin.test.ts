import { describe, expect, test } from "bun:test";

import { isWebSocketSameOrigin } from "./websocket/connection-identity.js";
import { OriginRejections } from "./origin-rejections.js";
import { createLogger } from "./logger.js";

test("loopback origin denials are debug and duplicate security denials carry bounded counts", () => {
  const lines: Array<{ level: number; origin: string; count: number }> = [];
  const logger = createLogger(
    { level: "debug" },
    { write: (line: string) => lines.push(JSON.parse(line)) },
  );
  let now = 0;
  const denied = new OriginRejections(() => now);
  denied.record(logger, "http://127.0.0.1:1234");
  denied.record(logger, "https://example.invalid/path?password=never-log");
  denied.record(logger, "https://example.invalid/another");
  expect(lines).toMatchObject([
    { level: 20, count: 1 },
    { level: 40, origin: "https://example.invalid", count: 1 },
  ]);
  now = 60001;
  denied.record(logger, "https://example.invalid");
  expect(lines.at(-1)?.count).toBe(2);
  expect(JSON.stringify(lines)).not.toContain("never-log");
});

describe("isWebSocketSameOrigin", () => {
  test("accepts exact same-origin websocket upgrades", () => {
    expect(isWebSocketSameOrigin("http://localhost:3737", "localhost:3737")).toBe(true);
    expect(isWebSocketSameOrigin("https://hoorse.example.com", "hoorse.example.com")).toBe(true);
    expect(isWebSocketSameOrigin("http://evil.localhost:32775", "evil.localhost:32775")).toBe(true);
    expect(isWebSocketSameOrigin("http://127.0.0.2:32775", "127.0.0.2:32775")).toBe(true);
  });

  test("accepts the canonical loopback names for each other on the same port", () => {
    expect(isWebSocketSameOrigin("http://127.0.0.1:32775", "localhost:32775")).toBe(true);
    expect(isWebSocketSameOrigin("http://localhost:32775", "127.0.0.1:32775")).toBe(true);
    expect(isWebSocketSameOrigin("http://[::1]:32775", "localhost:32775")).toBe(true);
    expect(isWebSocketSameOrigin("http://localhost:32775", "[::1]:32775")).toBe(true);
    expect(isWebSocketSameOrigin("http://[::1]:32775", "127.0.0.1:32775")).toBe(true);
    expect(isWebSocketSameOrigin("http://LOCALHOST:32775", "Localhost:32775")).toBe(true);
    expect(isWebSocketSameOrigin("http://[0:0:0:0:0:0:0:1]:32775", "localhost:32775")).toBe(true);
    expect(isWebSocketSameOrigin("http://localhost:32775", "[0:0:0:0:0:0:0:1]:32775")).toBe(true);
    expect(isWebSocketSameOrigin("http://localhost", "127.0.0.1:80")).toBe(true);
  });

  test("does not take a *.localhost name for a loopback alias", () => {
    expect(isWebSocketSameOrigin("http://evil.localhost:32775", "localhost:32775")).toBe(false);
    expect(isWebSocketSameOrigin("http://evil.localhost:32775", "127.0.0.1:32775")).toBe(false);
    expect(isWebSocketSameOrigin("http://evil.localhost:32775", "[::1]:32775")).toBe(false);
    expect(isWebSocketSameOrigin("http://localhost:32775", "evil.localhost:32775")).toBe(false);
    expect(isWebSocketSameOrigin("http://sub1.localhost:32775", "sub2.localhost:32775")).toBe(
      false,
    );
  });

  test("does not take another 127.x.y.z address for a loopback alias", () => {
    expect(isWebSocketSameOrigin("http://127.0.0.2:32775", "localhost:32775")).toBe(false);
    expect(isWebSocketSameOrigin("http://127.0.0.2:32775", "127.0.0.1:32775")).toBe(false);
    expect(isWebSocketSameOrigin("http://127.0.0.2:32775", "[::1]:32775")).toBe(false);
    expect(isWebSocketSameOrigin("http://localhost:32775", "127.0.0.2:32775")).toBe(false);
    expect(isWebSocketSameOrigin("http://127.0.0.2:32775", "127.0.0.3:32775")).toBe(false);
  });

  test("rejects loopback aliases on different ports", () => {
    expect(isWebSocketSameOrigin("http://127.0.0.1:32775", "localhost:3737")).toBe(false);
  });

  test("reads the Host as a URL authority does", () => {
    // A trailing colon is no port at all.
    expect(isWebSocketSameOrigin("http://localhost", "localhost:")).toBe(true);
    // An IPv6 Host must be bracketed.
    expect(isWebSocketSameOrigin("http://localhost", "::1")).toBe(false);
    expect(isWebSocketSameOrigin("http://localhost", "[::1]")).toBe(true);
    // IPv4 shorthand is the address it names.
    expect(isWebSocketSameOrigin("http://127.0.0.1:32775", "127.1:32775")).toBe(true);
    expect(isWebSocketSameOrigin("http://127.0.0.2:32775", "127.2:32775")).toBe(false);
    // The origin's scheme decides which port is the default.
    expect(isWebSocketSameOrigin("https://localhost", "localhost:443")).toBe(true);
    expect(isWebSocketSameOrigin("https://localhost:80", "localhost:80")).toBe(true);
  });

  test("rejects non-loopback cross-origin upgrades", () => {
    expect(isWebSocketSameOrigin("http://evil.example:32775", "localhost:32775")).toBe(false);
    expect(isWebSocketSameOrigin("http://127.0.0.1:32775", "hoorse.example.com:32775")).toBe(false);
  });
});
