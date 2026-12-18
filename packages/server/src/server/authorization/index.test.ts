import { expect, test } from "bun:test";
import {
  SESSION_INBOUND_MESSAGE_TYPES,
  SESSION_OUTBOUND_MESSAGE_TYPES,
  type SessionInboundMessage,
  type SessionOutboundMessage,
} from "@hoorse/protocol/messages";
import {
  DAEMON_PERMISSIONS,
  OWNER_PERMISSIONS,
  SessionAuthorization,
  type DaemonPermission,
} from "./index.js";

test("the owner can use every retained operation and an empty grant cannot mutate files", () => {
  const owner = new SessionAuthorization(OWNER_PERMISSIONS);
  expect(owner.listPermissions()).toEqual([...DAEMON_PERMISSIONS]);
  for (const type of SESSION_INBOUND_MESSAGE_TYPES)
    expect(owner.allowsInbound({ type } as SessionInboundMessage)).toBe(true);
  for (const type of SESSION_OUTBOUND_MESSAGE_TYPES)
    expect(owner.allowsOutbound({ type } as SessionOutboundMessage)).toBe(true);
  const empty = new SessionAuthorization([]);
  expect(
    empty.allowsInbound({
      type: "fs.entry.create.request",
      cwd: "/tmp",
      parentPath: ".",
      name: "x",
      kind: "directory",
      requestId: "b",
    }),
  ).toBe(false);
});

test.each([
  ["files.read", "file_explorer_request", "fs.entry.create.request"],
  ["files.read", "file_explorer_request", "fs.entry.delete.request"],
  ["daemon.read", "daemon.get_status.request", "restart_server_request"],
] as const)("%s grants its reads and refuses writes", (permission, read, write) => {
  const auth = new SessionAuthorization([permission]);
  expect(auth.allowsInbound({ type: read } as SessionInboundMessage)).toBe(true);
  expect(auth.allowsInbound({ type: write } as SessionInboundMessage)).toBe(false);
});

test("replacing permissions revokes the previous grant", () => {
  const auth = new SessionAuthorization(["files.write"]);
  auth.replacePermissions(["files.read"]);
  expect(auth.listPermissions()).toEqual(["files.read"]);
  for (const permission of DAEMON_PERMISSIONS)
    expect(auth.allowsPermission(permission as DaemonPermission)).toBe(permission === "files.read");
});
