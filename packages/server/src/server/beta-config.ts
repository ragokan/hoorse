import os from "node:os";
import path from "node:path";
import { BETA_DAEMON_PORT } from "@hoorse/protocol/daemon-endpoints";
import { isRecord } from "@hoorse/protocol/guards";

// Hoorse Beta's first config.json (UPDATE.md "Beta on studio"). The beta daemon writes it once,
// when its home has none, from production's config.json, which it only reads.

/** Production's daemon home on this Mac. */
export function productionDaemonHome(homedir: string = os.homedir()): string {
  return path.join(homedir, ".hoorse");
}

/**
 * The beta's config from production's parsed config.json (anything else when there is none). The
 * beta is a loopback daemon with no password, so no phone or other machine can pair with it: its
 * `daemon` section is the beta port and nothing else, leaving out production's password hash,
 * hostnames, tunnel names, origins, network opt-in and push token. OpenCode is production's
 * service, shared: external, with OpenCode's native credentials and production's URL without any
 * user or password in it. Log settings come across without a file path, which would make both
 * daemons write one file.
 */
export function betaInitialConfig(production: unknown): Record<string, unknown> {
  const source = isRecord(production) ? production : {};
  const opencode = isRecord(source.opencode) ? source.opencode : {};
  const service = isRecord(opencode.service) ? opencode.service : {};
  const url =
    service.mode === "external" && typeof service.url === "string" && URL.canParse(service.url)
      ? withoutCredentials(service.url)
      : undefined;
  const config: Record<string, unknown> = {
    version: 1,
    daemon: { listen: `127.0.0.1:${BETA_DAEMON_PORT}` },
    opencode: { service: { mode: "external", ...(url ? { url } : {}), passwordSource: "native" } },
  };
  if (isRecord(source.log)) {
    const { file, ...log } = source.log;
    const { path: _shared, ...rest } = isRecord(file) ? file : {};
    config.log = isRecord(file) ? { ...log, file: rest } : log;
  }
  return config;
}

function withoutCredentials(url: string): string {
  const parsed = new URL(url);
  if (!parsed.username && !parsed.password) return url;
  parsed.username = "";
  parsed.password = "";
  return parsed.href;
}
