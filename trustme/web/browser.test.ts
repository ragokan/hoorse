import { expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const alive = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

test("a browser the test started ends within seconds when its test runner is SIGKILLed", async () => {
  const root = mkdtempSync(join(tmpdir(), "trustme-browser-"));
  const fake = join(root, "browser.sh");
  // A browser that prints its DevTools line and then runs until it is signalled.
  writeFileSync(
    fake,
    `#!/bin/sh\necho "DevTools listening on ws://127.0.0.1:9/devtools/browser/x" >&2\nexec /bin/sleep 600\n`,
  );
  chmodSync(fake, 0o755);
  const module = pathToFileURL(join(import.meta.dir, "browser.ts")).href;
  const runner = Bun.spawn(
    [
      process.execPath,
      "-e",
      `import { startBrowser } from ${JSON.stringify(module)}; const { browser } = await startBrowser(${JSON.stringify(fake)}, [], ${JSON.stringify(root)}); process.stdout.write(browser.pid + "\\n"); setInterval(() => {}, 1000);`,
    ],
    { stdout: "pipe", stderr: "inherit" },
  );
  let pid = 0;
  try {
    pid = Number(new TextDecoder().decode((await runner.stdout.getReader().read()).value).trim());
    expect(pid).toBeGreaterThan(1);
    expect(alive(pid)).toBe(true);
    runner.kill("SIGKILL");
    await runner.exited;
    for (let i = 0; i < 400 && alive(pid); i++) await Bun.sleep(25);
    expect(alive(pid)).toBe(false);
  } finally {
    if (alive(pid))
      try {
        process.kill(-pid, "SIGKILL");
      } catch {}
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);
