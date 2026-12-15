import { expect, test } from "bun:test";

test("the daemon exposes the permission names agreed for OpenCode routing", async () => {
  const { DAEMON_PERMISSIONS } = await import("./messages.js");
  expect(DAEMON_PERMISSIONS).toEqual([
    "daemon.read",
    "daemon.manage",
    "session.read",
    "session.write",
    "session.manage",
    "files.read",
    "files.write",
    "automation.manage",
  ]);
});
