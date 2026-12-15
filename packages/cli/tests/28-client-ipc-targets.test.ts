import { test } from "bun:test";
import assert from "node:assert";
import { resolveDaemonPassword } from "../src/utils/client.js";
import { selectDaemonTarget, describeDaemonTarget } from "../src/utils/daemon-target.js";
import { resolveCliVersion } from "../src/version.js";

test("28-client-ipc-targets", async () => {
  {
    const target = selectDaemonTarget(
      { home: "/tmp/selected-home" },
      {
        HOORSE_HOME: "/tmp/env-home",
        HOORSE_HOST: "ignored:12345",
        HOORSE_LISTEN: "ignored:23456",
      },
    );
    assert.deepStrictEqual(target, { home: "/tmp/selected-home" });
    assert.strictEqual(describeDaemonTarget(target), "home /tmp/selected-home");
    assert.deepStrictEqual(
      selectDaemonTarget({}, { HOORSE_HOME: "/tmp/a", HOORSE_HOST: "unused:12345" }),
      { home: "/tmp/a" },
    );
  }

  {
    assert.match(resolveCliVersion(), /^\d+\.\d+\.\d+/);
  }

  {
    const previousEnv = process.env.HOORSE_PASSWORD;
    try {
      delete process.env.HOORSE_PASSWORD;
      assert.strictEqual(resolveDaemonPassword(), undefined);
      process.env.HOORSE_PASSWORD = "env-secret";
      assert.strictEqual(resolveDaemonPassword(), "env-secret");
      process.env.HOORSE_PASSWORD = "";
      assert.strictEqual(resolveDaemonPassword(), undefined, "An empty value counts as unset");
    } finally {
      if (previousEnv === undefined) {
        delete process.env.HOORSE_PASSWORD;
      } else {
        process.env.HOORSE_PASSWORD = previousEnv;
      }
    }
  }
}, 120_000);
