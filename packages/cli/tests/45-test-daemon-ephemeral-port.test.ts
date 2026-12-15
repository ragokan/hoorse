import { expect, test } from "bun:test";
import { runHoorseCli, startTestDaemon } from "./helpers/test-daemon.ts";

test("45-test-daemon-ephemeral-port", async () => {
  // Port zero leaves allocation to the listening daemon, with no reserve/release gap.
  const daemon = await startTestDaemon({ port: 0 });
  try {
    expect(daemon.port).toBeGreaterThan(0);
    expect(daemon.wsUrl).toBe(`ws://127.0.0.1:${daemon.port}`);
    const result = await runHoorseCli(daemon, [
      "daemon",
      "status",
      "--home",
      daemon.hoorseHome,
      "--json",
    ]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout).connectedDaemon).toBe("reachable");
  } finally {
    await daemon.stop();
  }
}, 120_000);
