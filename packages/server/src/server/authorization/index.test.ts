import { expect, test } from "bun:test";
import { DAEMON_PERMISSIONS, OWNER_PERMISSIONS, SessionAuthorization } from "./index.js";
import { INBOUND_PERMISSION, OUTBOUND_PERMISSION } from "./operation-permissions.js";

/** `Object.keys` with the keys' own type. */
function keysOf<K extends string>(record: Record<K, unknown>): K[];
function keysOf(record: Record<string, unknown>): string[] {
  return Object.keys(record);
}

test("the owner can use every retained operation and an empty grant cannot mutate files", () => {
  const owner = new SessionAuthorization(OWNER_PERMISSIONS);
  expect(owner.listPermissions()).toEqual([...DAEMON_PERMISSIONS]);
  for (const type of keysOf(INBOUND_PERMISSION)) expect(owner.allowsInbound({ type })).toBe(true);
  for (const type of keysOf(OUTBOUND_PERMISSION)) expect(owner.allowsOutbound({ type })).toBe(true);
  const empty = new SessionAuthorization([]);
  expect(empty.allowsInbound({ type: "fs.entry.create.request" })).toBe(false);
});

test.each([
  ["files.read", "file_explorer_request", "fs.entry.create.request"],
  ["files.read", "file_explorer_request", "fs.entry.delete.request"],
  ["daemon.read", "daemon.get_status.request", "restart_server_request"],
] as const)("%s grants its reads and refuses writes", (permission, read, write) => {
  const auth = new SessionAuthorization([permission]);
  expect(auth.allowsInbound({ type: read })).toBe(true);
  expect(auth.allowsInbound({ type: write })).toBe(false);
});

test("replacing permissions revokes the previous grant", () => {
  const auth = new SessionAuthorization(["files.write"]);
  auth.replacePermissions(["files.read"]);
  expect(auth.listPermissions()).toEqual(["files.read"]);
  for (const permission of DAEMON_PERMISSIONS)
    expect(auth.allowsPermission(permission)).toBe(permission === "files.read");
});
