import { getPidLockInfo } from "../pid-lock.js";

const DAEMON_PROCESS = new URL("../daemon-process.ts", import.meta.url).pathname;

export interface RunningDaemonProcess {
  child: Bun.Subprocess;
  listen: string;
  /** What the daemon printed to stdout and stderr so far. */
  output(): string;
  /** SIGTERM, then waits for the exit. */
  stop(): Promise<void>;
}

/**
 * The daemon as launchd and `hoorse daemon run` start it: one process that takes the lock in
 * `HOORSE_HOME`, logs to its daemon.log and publishes its endpoint in the lock once it listens.
 */
export async function startDaemonProcess(
  env: NodeJS.ProcessEnv,
  args: string[] = [],
): Promise<RunningDaemonProcess> {
  const home = env.HOORSE_HOME;
  if (!home) throw new Error("startDaemonProcess needs HOORSE_HOME");
  const child = Bun.spawn([process.execPath, DAEMON_PROCESS, ...args], {
    env,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  let output = "";
  const decoder = new TextDecoder();
  const readers = [child.stdout, child.stderr].map(async (stream) => {
    for await (const chunk of stream) output += decoder.decode(chunk, { stream: true });
  });
  const stop = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.kill("SIGTERM");
    await child.exited;
  };
  const deadline = Date.now() + 30_000;
  while (true) {
    if (child.exitCode !== null || child.signalCode !== null) {
      await Promise.all(readers);
      throw new Error(`Daemon exited ${child.exitCode ?? child.signalCode}: ${output}`);
    }
    const lock = await getPidLockInfo(home).catch(() => null);
    if (lock && lock.pid === child.pid && lock.listen)
      return { child, listen: lock.listen, output: () => output, stop };
    if (Date.now() > deadline) {
      await stop();
      throw new Error(`Daemon did not publish its endpoint: ${output}`);
    }
    await Bun.sleep(50);
  }
}
