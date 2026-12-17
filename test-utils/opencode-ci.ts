import { join } from "node:path";

export const DAEMON_E2E_FILES = [
  "./src/server/retained-services.e2e.test.ts",
  "./src/server/connected-clients/connected-clients.e2e.test.ts",
  "./src/server/daemon-e2e/filesystem.e2e.test.ts",
  "./src/server/daemon-e2e/git.e2e.test.ts",
  "./src/server/daemon-e2e/git-repos.e2e.test.ts",
  "./src/server/daemon-e2e/daemon-shutdown.e2e.test.ts",
  "./src/server/daemon-e2e/file-download.e2e.test.ts",
  "./src/opencode/bridge.e2e.test.ts",
  "./src/opencode/bridge-activation.e2e.test.ts",
  "./src/opencode/bridge-cold-folder.e2e.test.ts",
  "./src/opencode/plugin-annotations.e2e.test.ts",
  "./src/opencode/plugin-message-recovery.e2e.test.ts",
  "./src/opencode/client.e2e.test.ts",
  "./src/opencode/version.e2e.test.ts",
  "./src/opencode/background-offer.e2e.test.ts",
  "./src/server/daemon-e2e/auto-listen.e2e.test.ts",
  "./src/server/daemon-e2e/encrypted-route.e2e.test.ts",
  "./src/server/problem-log/daemon-problem-log.e2e.test.ts",
  "./src/server/push/push.e2e.test.ts",
  "./src/server/websocket-server.connect-timing.e2e.test.ts",
  "./src/server/websocket-server.file-transfer.e2e.test.ts",
  "./src/server/websocket-server.liveness.e2e.test.ts",
];

if (import.meta.main) {
  const command = [
    process.execPath,
    "test",
    "--isolate",
    "--parallel=3",
    "--timings=ci-timings/daemon-e2e.json",
    // The merge gate hides passing cases.
    ...(process.env.HOORSE_QUIET_TESTS === "1" ? ["--only-failures"] : []),
    ...DAEMON_E2E_FILES,
  ];
  if (process.argv.includes("--dry-run")) console.log(JSON.stringify(command));
  else {
    const child = Bun.spawn(command, {
      cwd: join(import.meta.dir, "../packages/server"),
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
    });
    process.exit(await child.exited);
  }
}
