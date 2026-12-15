// config.json is read through the native module (`readTextFile`), as the lock is.
import { join } from "path";
import { daemonStartProblem } from "@hoorse/protocol/daemon-start-check";
import { isRecord } from "@hoorse/protocol/guards";

/**
 * Why the daemon would refuse a managed start, or null when it would start. `hoorse daemon start`
 * drops every HOORSE_* setting from the environment, so the daemon it starts takes its listen
 * address, hostnames and password from config.json alone, and the daemon's own check runs here on
 * that file. A launchd agent can carry the password in its plist instead; started from the app,
 * that daemon would serve the network, a tunnel or a proxy with no password. Without this the app
 * would report the refusal only as an exit code.
 */
export async function daemonStartRefusal(
  home: string,
  cli: string,
  readTextFile: (path: string) => Promise<string | null>,
): Promise<string | null> {
  let config: unknown;
  try {
    const raw = await readTextFile(join(home, "config.json"));
    if (raw === null) return null;
    config = JSON.parse(raw);
  } catch {
    // No or unreadable config: the daemon writes its defaults, or the CLI reports the error.
    return null;
  }
  const daemon = isRecord(config) && isRecord(config.daemon) ? config.daemon : {};
  const { listen, hostnames, encryptedHostnames, allowNetworkWithoutPassword } = daemon;
  // A config.json of the wrong shape fails to load, which the CLI reports in the daemon's words.
  if (listen !== undefined && typeof listen !== "string") return null;
  if (hostnames !== undefined && hostnames !== true && !isStringList(hostnames)) return null;
  if (encryptedHostnames !== undefined && !isStringList(encryptedHostnames)) return null;
  const auth = isRecord(daemon.auth) ? daemon.auth : {};
  return daemonStartProblem(
    {
      listen,
      hostnames,
      encryptedHostnames,
      allowNetworkWithoutPassword: allowNetworkWithoutPassword === true,
      hasPassword: typeof auth.password === "string" && auth.password.length > 0,
    },
    { cli, hoorseHome: home },
  );
}

function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}
