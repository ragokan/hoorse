import { expect, test } from "bun:test";
import { testDirectory } from "./helpers/cleanup.ts";
import { assertSafeDaemonPort, getAvailablePort } from "../../../test-utils/ports";
import { runHoorseCli, startTestDaemon, testDaemonEnv } from "./helpers/test-daemon.ts";

const PROTECTED_PORTS = [6767, 6768, 6868, 6869, 3737, 3738, 49374];

test("44-test-daemon-port-guard", async () => {
  // Test daemons must never bind the production or dev daemon ports.
  const guardHome = await testDirectory("hoorse-guard-home-");
  for (const port of PROTECTED_PORTS) {
    const refusal = `Refusing to use port ${port}`;
    expect(() => assertSafeDaemonPort(port)).toThrow(refusal);
    await expect(startTestDaemon({ port })).rejects.toThrow(refusal);
    await expect(startTestDaemon({ env: { HOORSE_LISTEN: `[::1]:${port}` } })).rejects.toThrow(
      refusal,
    );
    expect(() => testDaemonEnv(guardHome, port)).toThrow(refusal);
    expect(() => testDaemonEnv(guardHome, 45000, { HOORSE_LISTEN: `127.0.0.1:${port}` })).toThrow(
      refusal,
    );
    await expect(
      runHoorseCli(
        {
          port: 45000,
          wsUrl: "ws://127.0.0.1:45000",
          hoorseHome: guardHome,
          workDir: "/tmp",
          process: null,
          stop: async () => {},
        },
        ["daemon", "status"],
        { env: { HOORSE_LISTEN: `127.0.0.1:${port}` } },
      ),
    ).rejects.toThrow(refusal);
  }

  const free = await getAvailablePort();
  expect(PROTECTED_PORTS).not.toContain(free);
  const env = testDaemonEnv(guardHome, free);
  expect(env.HOORSE_LISTEN).toBe(`127.0.0.1:${free}`);
  expect(env.HOORSE_HOME).toBe(guardHome);
  expect(env.HOME).toBe(guardHome);
  for (const key of ["XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME"]) {
    expect(env[key]?.startsWith(`${guardHome}/`)).toBe(true);
  }
});
