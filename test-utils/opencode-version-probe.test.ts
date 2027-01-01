// The harness's version probe: bounded when the binary hangs, patient when the host is slow.
import { expect, test } from "bun:test";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { setTimeout } from "node:timers/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startOpenCode } from "./opencode.js";
import { testOpenCodeVersion } from "./opencode-binary.js";
import { alive, fixturePID } from "./opencode-fixture-pids.js";

test.each([false, true])(
  "bounds a noisy hanging version probe and reaps it before rejecting (managed=%s)",
  async (managed) => {
    await using cleanup = new AsyncDisposableStack();
    const root = await mkdtemp(join(tmpdir(), "opencode-probe-"));
    cleanup.defer(() => rm(root, { recursive: true, force: true }));
    const binary = join(root, "probe");
    const pidFile = join(root, "pid");
    await writeFile(
      binary,
      // Use a shell fixture so this check does not also require another Bun runtime to boot.
      `#!/bin/sh\nprintf '%s' $$ > '${pidFile}'\nhead -c 200000 /dev/zero >&2\nprintf 'opencode v${testOpenCodeVersion()}\\n'\nexec sleep 30\n`,
    );
    await chmod(binary, 0o700);
    // Fresh executable validation on macOS can exceed 100 ms before the script runs.
    // Allow PID publication, while independently bounding a stuck/noisy probe below.
    const result = startOpenCode({ managed, binary, probeTimeoutMs: 1_000 }).then(
      () => "unexpected startup",
      (error) => String(error),
    );
    cleanup.defer(async () => {
      if (await Bun.file(pidFile).exists()) {
        const pid = fixturePID(await Bun.file(pidFile).text());
        if (alive(pid)) process.kill(pid, "SIGKILL");
      }
      await result;
    });
    const outcome = await Promise.race([result, setTimeout(2_000, "unbounded probe")]);
    expect(outcome).toContain("OpenCode version probe timed out");
    expect(alive(fixturePID(await Bun.file(pidFile).text()))).toBe(false);
  },
  30_000,
);

test("a version probe that takes 6 s on a starved host is waited for, not failed at 5 s", async () => {
  await using cleanup = new AsyncDisposableStack();
  const root = await mkdtemp(join(tmpdir(), "opencode-slow-probe-"));
  cleanup.defer(() => rm(root, { recursive: true, force: true }));
  const binary = join(root, "slow");
  // The probe is a process start, about 35 ms; under heavy load it was seen past 5 s. After the
  // probe the fixture refuses to serve, so the case ends with startup's own error.
  await writeFile(
    binary,
    `#!/bin/sh\nif [ "$1" = "--version" ]; then sleep 6; printf 'opencode v${testOpenCodeVersion()}\\n'; exit 0; fi\necho 'slow fixture does not serve' >&2\nexit 3\n`,
  );
  await chmod(binary, 0o700);
  const outcome = await startOpenCode({ binary }).then(
    () => "unexpected startup",
    (error) => String(error),
  );
  expect(outcome).not.toContain("version probe timed out");
  expect(outcome).toContain("slow fixture does not serve");
}, 60_000);
