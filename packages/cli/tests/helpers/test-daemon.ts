/** Isolated daemon launches on ephemeral ports, each in a process group of its own (cleanup.ts). */

import { join } from "path";
import { ciCommand } from "hoorse-oc-plugin/test-utils/ci-registry";
import { spawnTestProcess, testDirectory } from "./cleanup.ts";
import { CLI_COMMAND } from "./local-cli.ts";
import { isProcessRunning, readDaemonStatus, waitFor, type DaemonStatus } from "./process.ts";
import { assertSafeDaemonPort, assertSafeListenEnv } from "../../../../test-utils/ports";

/**
 * Environment for a daemon a test launches: an isolated home on an explicit port, with every
 * ambient HOORSE_* variable dropped. Throws for production and dev daemon ports, and for an
 * `extra` HOORSE_LISTEN override that names one.
 */
export function testDaemonEnv(
  hoorseHome: string,
  port: number,
  extra?: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  assertSafeDaemonPort(port);
  assertSafeListenEnv(extra);
  return {
    ...Object.fromEntries(
      Object.entries(process.env).filter(([key]) => !key.startsWith("HOORSE_")),
    ),
    HOORSE_HOME: hoorseHome,
    XDG_CONFIG_HOME: join(hoorseHome, "xdg-config"),
    XDG_DATA_HOME: join(hoorseHome, "xdg-data"),
    XDG_STATE_HOME: join(hoorseHome, "xdg-state"),
    XDG_CACHE_HOME: join(hoorseHome, "xdg-cache"),
    HOORSE_LISTEN: `127.0.0.1:${port}`,
    // Force no TTY to prevent QR code output
    CI: "true",
    ...extra,
    HOME: hoorseHome,
  };
}

/** Starts a daemon and waits until its status is `ready`. `logs()` is the tail of what it has printed. */
async function launch(
  [file, ...args]: string[],
  hoorseHome: string,
  env: NodeJS.ProcessEnv,
  ready: (status: DaemonStatus) => boolean,
) {
  const daemonProcess = spawnTestProcess(file, args, {
    cwd: join(import.meta.dirname, "..", ".."),
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let logs = "";
  for (const stream of [daemonProcess.stdout, daemonProcess.stderr])
    stream?.on("data", (chunk) => {
      logs = (logs + chunk.toString()).slice(-8000);
    });
  await waitFor(
    async () => ready(await readDaemonStatus(hoorseHome)),
    120000,
    "daemon did not become ready in time",
  ).catch((error: unknown) => {
    throw new Error(`The test daemon did not start. It printed:\n${logs}`, { cause: error });
  });
  return { daemonProcess, logs: () => logs };
}

/** Runs the daemon's entry point (`daemon-process.ts`) for a home and port until it reports running. */
export function startDaemonProcess(hoorseHome: string, port: number) {
  return launch(
    [process.execPath, "../server/src/server/daemon-process.ts"],
    hoorseHome,
    testDaemonEnv(hoorseHome, port),
    ({ localDaemon, pid }) => localDaemon === "running" && pid !== null && isProcessRunning(pid),
  );
}

/**
 * Runs `hoorse daemon run` in a new home until it answers. Port 0 lets the daemon allocate its own
 * port, with no reserve/release gap another listener could take. Returns the home.
 */
export async function startTestDaemon(
  options: { port?: number; env?: NodeJS.ProcessEnv } = {},
): Promise<string> {
  const hoorseHome = await testDirectory("hoorse-e2e-home-");
  await launch(
    // In CI it registers itself before it runs (ci-registry.ts), and the gate stops it by that when
    // a run is cut short.
    ciCommand([...CLI_COMMAND, "daemon", "run"]),
    hoorseHome,
    testDaemonEnv(hoorseHome, options.port ?? 0, options.env),
    (status) => status.connectedDaemon === "reachable",
  );
  return hoorseHome;
}
