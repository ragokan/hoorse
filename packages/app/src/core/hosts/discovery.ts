// Local daemon discovery (docs/client-api.md §2.1): `~/.hoorse/hoorse.pid` → `config.json`
// `daemon.listen` → 127.0.0.1:3737. `HOORSE_HOME` overrides `~/.hoorse`. The credential is read
// fresh on every connect attempt because it rotates when the daemon restarts.
import { signal, type Accessor } from "nsh";
import fs from "fs/promises";
import os from "os";
import process from "process";
import { BETA_DAEMON_PORT } from "@hoorse/protocol/daemon-endpoints";
import { trustme } from "#trustme";
import { APP_CHANNEL, BETA_DAEMON_HOME_NAME, type AppChannel } from "../native/app-channel";

export const DEFAULT_LISTEN = "127.0.0.1:3737";
const BETA_LISTEN = `127.0.0.1:${BETA_DAEMON_PORT}`;

export interface LocalEndpoint {
  /** `host:port` the daemon listens on. */
  listen: string;
  /** `ws://<listen>/ws`. */
  url: string;
  /** The daemon's id from the pid file, to bind the client to (`expectServerId`). */
  serverId?: string;
  pid?: number;
  hostname?: string;
  source: "pid" | "config" | "default";
}

/** The home the Mac app's local daemon controller resolved (its login shell's HOORSE_HOME), once known. */
let controllerHome: string | null = null;

/**
 * The Mac app's local daemon controller found the daemon's home (system/local-daemon: HOORSE_HOME
 * from the login shell, else ~/.hoorse): core reads the lock, config and credential there, so both
 * see the same daemon. NSH's own `process.env` holds HOORSE_HOME only when the app was launched with it.
 */
export function setLocalDaemonHome(home: string | null): void {
  controllerHome = home ? home.replace(/\/+$/, "") || "/" : null;
}

export function hoorseHome(channel: AppChannel = APP_CHANNEL): string {
  if (channel === "beta") return `${os.homedir()}/${BETA_DAEMON_HOME_NAME}`;
  if (channel === "trustme" && trustme) return `${os.homedir()}/${trustme.desktopProfile.daemon.homeName}`;
  if (controllerHome) return controllerHome;
  let override: string | undefined;
  try {
    override = process.env.HOORSE_HOME;
  } catch {
    override = undefined;
  }
  if (override && override.trim()) return override.replace(/\/+$/, "");
  return `${os.homedir()}/.hoorse`;
}

/** Reads one file of the daemon's home (pid file, config.json, local-credential); undefined when unreadable. */
export type DaemonFileReader = (path: string) => Promise<string | undefined>;

const readFromDisk: DaemonFileReader = async (path) => {
  try {
    return await fs.readFile(path, "utf8");
  } catch {
    return undefined;
  }
};

let daemonFileReader: DaemonFileReader = readFromDisk;

/** Tests substitute the daemon home's file reads; null restores the disk. */
export function setDaemonFileReader(reader: DaemonFileReader | null): void {
  daemonFileReader = reader ?? readFromDisk;
}

async function readText(path: string): Promise<string | undefined> {
  return daemonFileReader(path);
}

/** `auto:3737` / `3737` / `host:port`; unix sockets are not reachable here (TCP only). */
export function parseListen(value: unknown): string | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined;
  const listen = value.trim();
  if (listen.startsWith("/") || listen.startsWith("unix:")) return undefined;
  const auto = /^auto:(\d+)$/.exec(listen);
  if (auto) return `127.0.0.1:${auto[1]}`;
  if (/^\d+$/.test(listen)) return `127.0.0.1:${listen}`;
  if (/^(?:\[[^\]]+\]|[^:/\s]+):\d+$/.test(listen)) return listen.replace(/^0\.0\.0\.0:/, "127.0.0.1:");
  return undefined;
}

export async function discoverLocalDaemon(home?: string, channel: AppChannel = APP_CHANNEL): Promise<LocalEndpoint> {
  home ??= hoorseHome(channel);
  const fallback = channel === "beta" ? BETA_LISTEN : channel === "trustme" && trustme ? trustme.daemonListen : DEFAULT_LISTEN;
  const pidText = await readText(`${home}/hoorse.pid`);
  if (pidText) {
    try {
      const pid = JSON.parse(pidText) as { listen?: unknown; serverId?: unknown; pid?: unknown; hostname?: unknown };
      const listen = parseListen(pid.listen);
      if (listen && (channel === "stable" || listen === fallback))
        return {
          listen,
          url: `ws://${listen}/ws`,
          ...(typeof pid.serverId === "string" ? { serverId: pid.serverId } : {}),
          ...(typeof pid.pid === "number" ? { pid: pid.pid } : {}),
          ...(typeof pid.hostname === "string" ? { hostname: pid.hostname } : {}),
          source: "pid",
        };
    } catch {
      // A pid file mid-write: fall through to the config.
    }
  }
  const configText = channel === "stable" ? await readText(`${home}/config.json`) : undefined;
  if (configText) {
    try {
      const config = JSON.parse(configText) as { daemon?: { listen?: unknown } };
      const listen = parseListen(config.daemon?.listen);
      if (listen) return { listen, url: `ws://${listen}/ws`, source: "config" };
    } catch {
      // Malformed config: use the default.
    }
  }
  return { listen: fallback, url: `ws://${fallback}/ws`, source: "default" };
}

/** The local daemon's credential, trimmed; undefined when the file is missing. */
export async function readLocalCredential(home = hoorseHome()): Promise<string | undefined> {
  const text = await readText(`${home}/local-credential`);
  const token = text?.trim();
  return token ? token : undefined;
}

// ---- the local daemon's identity (use-is-local-daemon.ts) ----

const localServerIdSignal = signal<string | null>(null);

/**
 * The serverId the local daemon reports while it runs (its pid file, the desktop app's lock
 * read), or null. Tracked; refreshed by `refreshLocalDaemonServerId` (every connect does it).
 */
export const localDaemonServerId: Accessor<string | null> = () => localServerIdSignal();

/** Re-reads the local daemon's serverId from `hoorse.pid`. */
export async function refreshLocalDaemonServerId(home = hoorseHome()): Promise<string | null> {
  let serverId: string | null = null;
  const text = await readText(`${home}/hoorse.pid`);
  if (text) {
    try {
      const pid = JSON.parse(text) as { serverId?: unknown };
      if (typeof pid.serverId === "string" && pid.serverId) serverId = pid.serverId;
    } catch {
      // A pid file mid-write: keep the last answer.
      return localServerIdSignal();
    }
  }
  if (localServerIdSignal() !== serverId) localServerIdSignal.set(serverId);
  return serverId;
}
