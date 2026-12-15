import { test } from "bun:test";
import assert from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runLocalHoorse } from "./helpers/local-cli.ts";
import { startTestDaemon } from "./helpers/test-daemon.ts";
import { removeAfterTest } from "./helpers/cleanup.ts";

test("41-daemon-auth-command-errors", async () => {
  const daemon = await startTestDaemon({
    env: { HOORSE_PASSWORD: "shared-secret" },
  });

  const clientCwd = mkdtempSync(join(tmpdir(), "hoorse-41-client-"));
  removeAfterTest(clientCwd);

  async function authError(password: string) {
    const result = await runLocalHoorse(
      ["daemon", "restart", "--json"],
      { HOORSE_HOME: daemon.hoorseHome, HOORSE_PASSWORD: password },
      clientCwd,
    );
    assert.notStrictEqual(result.exitCode, 0, "restart should fail without a valid password");
    return JSON.parse(result.stderr.toString()).error as {
      code: string;
      message: string;
      details: string;
    };
  }

  try {
    {
      const error = await authError("wrong-secret");
      assert.strictEqual(error.code, "AUTH_FAILED");
      assert.match(error.message, /Incorrect password/);
      assert.match(error.details, /HOORSE_PASSWORD/);
      assert.doesNotMatch(error.details, /daemon start/);
    }
  } finally {
    await daemon.stop();
    rmSync(clientCwd, { recursive: true, force: true });
  }
}, 120_000);
