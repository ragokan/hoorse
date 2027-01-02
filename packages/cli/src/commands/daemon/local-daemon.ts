import {
  resolveHoorseHome,
  startDaemonInstance,
  type CliIdentity,
} from "@hoorse/server/daemon-control";
import { daemonLaunchCommand } from "@hoorse/server/runtime";

export async function launchLocalDaemon(options: {
  home: string;
  /** The identity the CLI runs as (`createCli`). */
  identity: CliIdentity;
  timeoutMs?: number;
  foreground?: boolean;
}) {
  const abort = new AbortController();
  const cancel = () => abort.abort();
  process.once("SIGINT", cancel);
  process.once("SIGTERM", cancel);
  try {
    const launch = daemonLaunchCommand();
    return await startDaemonInstance({
      home: resolveHoorseHome({ HOORSE_HOME: options.home }),
      ...launch,
      env: process.env,
      mode: options.foreground ? "deployment" : "managed",
      foreground: options.foreground,
      timeoutMs: options.timeoutMs,
      signal: abort.signal,
      onReady: options.foreground
        ? (instance) =>
            process.stdout.write(`Listening on ${instance.listen} (PID ${instance.pid})\n`)
        : undefined,
    });
  } finally {
    process.removeListener("SIGINT", cancel);
    process.removeListener("SIGTERM", cancel);
  }
}

export function parseTimeoutMs(raw: unknown, fallback = 600_000): number {
  if (raw === undefined) return fallback;
  const seconds = Number(raw);
  if (!Number.isFinite(seconds) || seconds <= 0)
    throw { code: "INVALID_TIMEOUT", message: "Timeout must be a positive number of seconds." };
  return Math.ceil(seconds * 1000);
}
