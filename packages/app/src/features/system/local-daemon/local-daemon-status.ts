// The query (LOCAL_DAEMON_STATUS_QUERY_KEY) is a signal here: read when Settings opens, written by the
// listener with what main pushes. "Main" is local-daemon-native.ts, asked through `invokeDesktopCommand`.
import { signal } from "nsh";
import { isRecord } from "@hoorse/protocol/guards";
import { invokeDesktopCommand, localDaemonAvailable } from "./local-daemon-native";

/** `service` is the user's installed launchd agent. */
type StartedBy = "app" | "service" | "other";

/**
 * What to run to stop a stray daemon, when main names it: the beta has no launchd agent, so it
 * names its own CLI and home rather than production's agent.
 */
interface StrayStop {
  stopCommands?: string[];
}

/** What the desktop main process sees in the daemon home. Owned by local-daemon.ts. */
export type LocalDaemonStatus =
  | { state: "stopped" }
  | ({ state: "starting"; startedBy: StartedBy } & StrayStop)
  | ({
      state: "running";
      startedBy: StartedBy;
      pid: number;
      listen: string;
      serverId: string | null;
      /** Hoorse - Daemonless: the plugin's ID for this Mac, which This computer moves to. */
      hostId?: string;
    } & StrayStop)
  | { state: "failed"; message: string };

function parseStrayStop(raw: Record<string, unknown>): StrayStop {
  const commands = raw.stopCommands;
  return Array.isArray(commands) &&
    commands.length > 0 &&
    commands.every((command) => typeof command === "string")
    ? { stopCommands: commands as string[] }
    : {};
}

function parseStartedBy(value: unknown): StartedBy {
  return value === "app" || value === "service" ? value : "other";
}

/**
 * A daemon some other launcher started that is neither this app's nor the installed OS service the
 * user set up on purpose. Only this one is worth a notice.
 */
export function isStrayDaemon(status: LocalDaemonStatus | null): boolean {
  return (
    (status?.state === "running" || status?.state === "starting") && status.startedBy === "other"
  );
}

export function parseLocalDaemonStatus(raw: unknown): LocalDaemonStatus | null {
  if (!isRecord(raw)) return null;
  switch (raw.state) {
    case "stopped":
      return { state: "stopped" };
    case "starting":
      return {
        state: "starting",
        startedBy: parseStartedBy(raw.startedBy),
        ...parseStrayStop(raw),
      };
    case "running":
      if (typeof raw.pid !== "number" || typeof raw.listen !== "string") return null;
      return {
        state: "running",
        startedBy: parseStartedBy(raw.startedBy),
        pid: raw.pid,
        listen: raw.listen,
        serverId: typeof raw.serverId === "string" ? raw.serverId : null,
        ...(typeof raw.hostId === "string" && raw.hostId ? { hostId: raw.hostId } : {}),
        ...parseStrayStop(raw),
      };
    case "failed":
      return { state: "failed", message: typeof raw.message === "string" ? raw.message : "" };
    default:
      return null;
  }
}

/** The query's data: undefined until main first answers or pushes. */
const statusData = signal<LocalDaemonStatus | null | undefined>(undefined);
/** `isFetched`: main answered once. */
const fetched = signal(false);
let inFlight: Promise<void> | null = null;

/** `queryClient.setQueryData(LOCAL_DAEMON_STATUS_QUERY_KEY, status)`. */
export function setLocalDaemonStatusData(status: LocalDaemonStatus | null): void {
  statusData.set(status);
}

async function loadLocalDaemonStatus(): Promise<LocalDaemonStatus | null> {
  return parseLocalDaemonStatus(await invokeDesktopCommand("desktop_local_daemon_status"));
}

/** Fetches the status (one at a time); a failure leaves the last answer (`retry: false`). */
function fetchLocalDaemonStatus(): Promise<void> {
  inFlight ??= loadLocalDaemonStatus()
    .then((status) => {
      statusData.set(status);
      fetched.set(true);
    })
    .catch((error) => console.warn("[LocalDaemon] status unavailable", error))
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}

/** Read when Settings opens (`staleTimeMs: 0`: every mount asks again); the listener writes the changes main pushes. */
export function useLocalDaemonStatus(): () => LocalDaemonStatus | null {
  if (localDaemonAvailable()) void fetchLocalDaemonStatus();
  return () => statusData() ?? null;
}

/**
 * The server ID main reads from the running local daemon's lock: null while none runs. The
 * listener keeps it current, so the many readers never fetch again on mount (`staleTimeMs: 60_000`,
 * `refetchOnMount: false`): only the first read fetches.
 */
export function useLocalDaemonReportedId(): () => {
  serverId: string | null;
  hostId: string | null;
} {
  if (localDaemonAvailable() && !fetched() && statusData() === undefined) void fetchLocalDaemonStatus();
  return () => {
    const data = statusData();
    return {
      serverId: data?.state === "running" ? data.serverId : null,
      hostId: data?.state === "running" ? (data.hostId ?? null) : null,
    };
  };
}

export async function startLocalDaemon(): Promise<LocalDaemonStatus | null> {
  return parseLocalDaemonStatus(await invokeDesktopCommand("desktop_local_daemon_start"));
}
