import { expect, test } from "bun:test";

// The import builds every message schema: 0.7 s alone, 1.7 s at load, and 4.2 s seen on a busy gate,
// most of Bun's default 5 s. The work is real, so the case gets room.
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
}, 60_000);
