/** Runs a service-manager command and resolves its stdout; rejects when it fails. */
export type RunSupervisorCommand = (file: string, args: string[]) => Promise<string>;

function positivePid(value: string | undefined): number | null {
  const pid = Number(value);
  return Number.isInteger(pid) && pid > 0 ? pid : null;
}

/**
 * The PID launchd runs for the installed Hoorse agent, or null when no such agent is installed or
 * running. The agent execs the daemon, so its PID is the PID in the daemon's lock. Any failure to
 * ask means no match: the caller then treats the daemon as a stray.
 *
 * `label` is the identity `hoorse daemon service` prints a definition for; UPDATE.md "Installed
 * identities" owns it. The CLI installs nothing, so the only record that a daemon is the service
 * the user set up is launchd itself. The beta queries its own label and does not register a job.
 */
export async function readServiceMainPid(
  run: RunSupervisorCommand,
  label: string | null,
): Promise<number | null> {
  if (!label) return null;
  try {
    // `launchctl list <label>` asks the caller's own launchd domain and prints `"PID" = n;` only
    // while the job runs.
    const output = await run("launchctl", ["list", label]);
    return positivePid(/"PID"\s*=\s*(\d+);/.exec(output)?.[1]);
  } catch {
    // Not installed, not loaded, or launchd unreachable.
    return null;
  }
}
