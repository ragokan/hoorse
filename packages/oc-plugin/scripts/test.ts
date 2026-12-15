// usage: bun run test [bun test arguments]
// Runs the plugin's tests under a private home (test-utils/private-home.ts), never the user's own.
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { privateHome } from "../test-utils/private-home";

// Unix socket paths must stay short, and the macOS per-user TMPDIR is long.
const root = mkdtempSync("/tmp/oc-plugin-test.");
// The terminal signals the whole group; wait for the tests to stop, then clean up.
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => {});
try {
  const tests = Bun.spawn(
    [process.execPath, "--no-env-file", "test", "--isolate", ...process.argv.slice(2)],
    {
      cwd: join(import.meta.dir, ".."),
      env: { ...process.env, ...privateHome(root) },
      stdio: ["inherit", "inherit", "inherit"],
    },
  );
  process.exitCode = await tests.exited;
} finally {
  rmSync(root, { recursive: true, force: true });
}
