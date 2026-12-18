import { join } from "node:path";
import { spawnTestProcess } from "./opencode-process";

/**
 * The dev daemon a test starts: its runner (packages/server/scripts/dev-runner.ts) under the test
 * process guardian, so the runner and the daemon end with the test, also when the test is killed.
 * Started by hand they outlived the run that started them, a day and more.
 */
export async function startDevDaemon(repoRoot: string, home: string) {
  const child = await spawnTestProcess(
    {
      binary: process.execPath,
      args: [join(repoRoot, "packages/server/scripts/dev-runner.ts")],
      stdio: false,
    },
    {
      cwd: join(repoRoot, "packages/server"),
      env: {
        ...process.env,
        HOORSE_HOME: home,
        XDG_CONFIG_HOME: join(home, "xdg-config"),
        XDG_DATA_HOME: join(home, "xdg-data"),
        XDG_STATE_HOME: join(home, "xdg-state"),
        XDG_CACHE_HOME: join(home, "xdg-cache"),
        HOORSE_LISTEN: "127.0.0.1:0",
        HOORSE_NODE_ENV: "development",
      },
    },
  );
  let output = "";
  for (const stream of [child.stdout, child.stderr])
    stream.on("data", (data) => {
      output += String(data);
    });
  return { child, output: () => output };
}
