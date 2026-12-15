import { expect, test } from "bun:test";
import { parseHostTarget } from "./host-target.js";

test.each([
  ["127.0.0.1:3737", "ws://127.0.0.1:3737/ws"],
  ["4321", "ws://127.0.0.1:4321/ws"],
  ["[::1]:4321", "ws://[::1]:4321/ws"],
  ["build-box.example.:3737", "ws://build-box.example.:3737/ws"],
  ["unix:///tmp/hoorse.sock", "ws+unix:///tmp/hoorse.sock:/ws"],
  ["/tmp/hoorse.sock", "ws+unix:///tmp/hoorse.sock:/ws"],
])("a daemon's listen address %s is dialed at %s", (listen, url) => {
  expect(parseHostTarget(listen).url).toBe(url);
});
test.each([
  "",
  "ssh://build-box",
  "tcp://127.0.0.1:3737",
  "ws://127.0.0.1:3737/ws",
  "unix://",
  "C:\\Users\\socket",
  "alice:example-secret@localhost:3737",
  "not-a-scheme://localhost:3737",
  "localhost/path:3737",
  "localhost?password=example-secret:3737",
  "localhost#example-secret:3737",
])("invalid target syntax is rejected without echoing %s", (connection) => {
  expect(() => parseHostTarget(connection)).toThrow("Invalid host connection");
});
