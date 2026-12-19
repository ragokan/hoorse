import { Command } from "commander";
import { DaemonConnectionError } from "@hoorse/client/internal/daemon-client";
import type { DaemonGetStatusResponse } from "@hoorse/protocol/messages";
import {
  readDaemonInstance,
  type CliIdentity,
  readStartFailure,
  daemonLogPath,
  isSameDaemonInstance,
  DaemonInstanceError,
} from "@hoorse/server/daemon-control";
import { readPersistedConfig, resolveConfigFromPersisted } from "@hoorse/server/configuration";
import { connectToDaemon, buildDaemonConnectionCommandError } from "../../utils/client.js";
import { withOutput, toCommandError, type CommandOptions } from "../../output/index.js";
import { addJsonAndDaemonHomeOptions } from "../../utils/command-options.js";
import type { DaemonTarget } from "../../utils/daemon-target.js";

export function daemonStatusCommand(): Command {
  return addJsonAndDaemonHomeOptions(
    new Command("status").description("Observe the selected daemon and its published endpoint"),
  ).action(withOutput(runStatusCommand));
}

async function runStatusCommand(options: CommandOptions, _command: Command) {
  const target = options.daemonTarget;
  const instance = await readDaemonInstance(target.home);
  const local = await localStatus(target.home, instance);
  const observed = instance?.listen
    ? await probeDaemonStatus(target, instance, local, options.identity)
    : { connectedDaemon: "not_probed" };
  const data: Record<string, unknown> = { ...local, ...observed };
  return {
    type: "single" as const,
    data,
    schema: {
      renderHuman: () => renderStatusHuman(data),
    },
  };
}

type DaemonStatusPayload = DaemonGetStatusResponse["payload"];
type ListenAddress = NonNullable<DaemonStatusPayload["addresses"]>[number];

const ADDRESS_KIND_LABELS: Record<string, string> = {
  loopback: "localhost",
  lan: "LAN",
  tailscale: "Tailscale",
};

function formatAddressLine(entry: ListenAddress): string {
  const endpoint = entry.address.includes(":")
    ? `[${entry.address}]:${entry.port}`
    : `${entry.address}:${entry.port}`;
  const label = ADDRESS_KIND_LABELS[entry.kind] ?? entry.kind;
  // lo and lo0 tell the reader nothing.
  const where = entry.interface && entry.kind !== "loopback" ? ` (${entry.interface})` : "";
  return `  ${label.padEnd(9)}  ${endpoint}${where}`;
}

/** One `key: value` line per field; addresses get a line each. */
export function renderStatusHuman(data: Record<string, unknown>): string {
  return Object.entries(data)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => {
      if (key === "addresses" && Array.isArray(value)) {
        const addresses: ListenAddress[] = value;
        if (addresses.length === 0) return "addresses: none";
        return ["addresses:", ...addresses.map(formatAddressLine)].join("\n");
      }
      return `${key}: ${typeof value === "string" ? value : JSON.stringify(value)}`;
    })
    .join("\n");
}

/**
 * How long the probe waits for the daemon's hello and then for its status, each. A daemon on a busy
 * host answers in seconds (a password check alone is a bcrypt run), and a wrong "unreachable" sends
 * the reader to restart a daemon that is only slow.
 */
const STATUS_PROBE_TIMEOUT_MS = 5_000;

export async function probeDaemonStatus(
  target: DaemonTarget,
  instance: Awaited<ReturnType<typeof readDaemonInstance>>,
  local: Record<string, unknown>,
  identity: CliIdentity,
) {
  let connectedDaemon = "unreachable";
  let note: string | undefined;
  let live: Record<string, unknown> = {};
  let client: Awaited<ReturnType<typeof connectToDaemon>> | undefined;
  try {
    client = await connectToDaemon({
      target,
      identity,
      instance: instance ?? undefined,
      timeout: STATUS_PROBE_TIMEOUT_MS,
    });
  } catch (error) {
    const failure = buildDaemonConnectionCommandError({ target, identity, error });
    connectedDaemon = "unreachable";
    if (failure.code === "AUTH_REQUIRED") connectedDaemon = "auth_required";
    if (failure.code === "AUTH_FAILED") connectedDaemon = "auth_failed";
    note = failure.message;
  }
  if (!client) return { connectedDaemon, note };
  try {
    let requestError: unknown;
    const status = await client
      .getDaemonStatus({ timeout: STATUS_PROBE_TIMEOUT_MS })
      .catch((error: unknown) => {
        requestError = error;
        return null;
      });
    // Recheck even when the RPC times out before combining local and live observations.
    const current = await readDaemonInstance(target.home);
    if (instance && (!current || !isSameDaemonInstance(instance, current)))
      throw new DaemonInstanceError(
        "DAEMON_REPLACED",
        "Daemon exited or was replaced during status observation.",
      );
    const info = client.getLastServerInfoMessage();
    live = { serverId: info?.serverId, daemonVersion: info?.version };
    connectedDaemon = client.isConnected ? "reachable" : "unreachable";
    if (!status) {
      const failure = toCommandError(requestError);
      note = `Status details unavailable (${failure.code}): ${failure.message}`;
      if (
        !client.isConnected ||
        !(requestError instanceof DaemonConnectionError) ||
        requestError.code !== "DAEMON_REQUEST_TIMEOUT"
      ) {
        throw { ...failure, message: note, details: { ...local, ...live, connectedDaemon } };
      }
    } else {
      live = {
        ...live,
        daemonVersion: status.version,
        workerPid: status.pid,
        daemonNode: status.nodePath,
        passwordRequired: status.passwordRequired,
        addresses: status.addresses,
      };
    }
  } finally {
    await client.close();
  }
  return { ...live, connectedDaemon, note };
}

async function localStatus(home: string, instance: Awaited<ReturnType<typeof readDaemonInstance>>) {
  const config = resolveConfigFromPersisted(
    home,
    readPersistedConfig(home, { defaultsIfMissing: true }),
    { env: {} },
  );
  let localDaemon = "stopped";
  if (instance) localDaemon = instance.listen ? "running" : "not_ready";
  // A stopped daemon whose last start failed says why, as daemon.log does.
  const failure = instance ? null : await readStartFailure(home);
  return {
    home,
    pid: instance?.pid ?? null,
    startedAt: instance?.startedAt ?? null,
    listen: instance?.listen ?? null,
    serverId: instance?.serverId ?? undefined,
    hostname: instance?.hostname ?? null,
    configuredListen: config.listen,
    ...(config.allowNetworkWithoutPassword ? { allowNetworkWithoutPassword: true } : {}),
    localDaemon,
    ...(failure
      ? {
          lastStartFailure: failure.reason,
          lastStartFailureAt: failure.at,
        }
      : {}),
    logPath: daemonLogPath(home),
  };
}
