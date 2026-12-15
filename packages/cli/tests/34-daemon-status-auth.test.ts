import { test } from "bun:test";
import assert from "node:assert";

import { runLocalHoorse } from "./helpers/local-cli.ts";
import { startTestDaemon } from "./helpers/test-daemon.ts";

test("34-daemon-status-auth", async () => {
  const daemon = await startTestDaemon({
    env: { HOORSE_PASSWORD: "shared-secret" },
  });

  try {
    {
      const result = await runLocalHoorse(["daemon", "status", "--json"], {
        HOORSE_HOME: daemon.hoorseHome,
        HOORSE_PASSWORD: "",
      });

      assert.strictEqual(result.exitCode, 0, "status should still succeed");
      const status = JSON.parse(result.stdout.toString());

      assert.strictEqual(status.localDaemon, "running");
      assert.strictEqual(status.connectedDaemon, "reachable");
      assert(!("runningAgents" in status), "status should not fetch agent counts");
      assert(!("idleAgents" in status), "status should not fetch agent counts");
      assert.doesNotMatch(status.note ?? "", /Password required|not reachable/i);
    }

    {
      const result = await runLocalHoorse(["daemon", "status", "--json"], {
        HOORSE_HOME: daemon.hoorseHome,
        HOORSE_PASSWORD: "wrong-secret",
      });

      assert.strictEqual(result.exitCode, 0, "status should still succeed");
      const status = JSON.parse(result.stdout.toString());

      assert.strictEqual(status.localDaemon, "running");
      assert.strictEqual(status.connectedDaemon, "auth_failed");
      assert.match(status.note, /Incorrect password/i);
      assert.doesNotMatch(status.note, /not reachable/i);
    }

    {
      const result = await runLocalHoorse(["daemon", "status", "--json"], {
        HOORSE_HOME: daemon.hoorseHome,
        HOORSE_PASSWORD: "shared-secret",
      });

      assert.strictEqual(result.exitCode, 0, "status should succeed with password");
      const status = JSON.parse(result.stdout.toString());

      assert.strictEqual(status.localDaemon, "running");
      assert.strictEqual(status.connectedDaemon, "reachable");
      assert(!("runningAgents" in status), "status should not fetch agent counts");
      assert(!("idleAgents" in status), "status should not fetch agent counts");
    }
  } finally {
    await daemon.stop();
  }
});
