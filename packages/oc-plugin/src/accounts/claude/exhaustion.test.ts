import { expect, test } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { startIsolated } from "./isolated";

test("native OpenCode preserves a launch refusal and countdown without retrying or falling back", async () => {
  const service = await startIsolated();
  try {
    await service.claudeReady();
    const attempts = join(service.root, "refusals");
    const proxy = join(service.root, "proxy-bin/cc-proxy");
    // Refuses chat launches only, as auto-resume-fixture.ts does: OpenCode's sessionless model
    // probe can start after claudeReady() returns and keeps the normal fake proxy.
    await writeFile(
      proxy,
      `#!/bin/sh
if [ "$1" = run ] && [ "$2" = --session ]; then
  echo attempt >> '${attempts}'
  echo 'All accounts are spent; retry in 3798 seconds' >&2
  exit 75
fi
${await Bun.file(proxy).text()}`,
      { mode: 0o700 },
    );
    const session = await service.claudeSession({ title: "Pool refusal" });
    await service.call(`/api/session/${session}/prompt`, {
      text: "synthetic refusal check",
      system: "x".repeat(256 * 1024),
    });
    await service.call(`/api/experimental/session/${session}/wait`, {});
    const result = (await service.call(`/api/session/${session}`)).data;
    expect(result.outcome).toBe("failed");
    const messages = JSON.stringify(await service.call(`/api/session/${session}/message`));
    expect(messages).toContain("Claude Code process exited with code 75");
    expect(messages).toContain("All accounts are spent; retry in 3798 seconds");
    expect(messages).not.toContain("Broken pipe");
    expect(await Bun.file(attempts).text()).toBe("attempt\n");
  } finally {
    await service.cleanup();
  }
}, 60_000);
