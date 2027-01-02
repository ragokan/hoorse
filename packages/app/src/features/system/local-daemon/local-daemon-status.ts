// The query (LOCAL_DAEMON_STATUS_QUERY_KEY) is a signal here: read when Settings opens, written by the
// listener with what the controller (local-daemon.ts) pushes.
import { signal } from "nsh";
import type { LocalDaemonStatus } from "./local-daemon";
import { getLocalDaemon, localDaemonAvailable } from "./local-daemon-native";

/**
 * A daemon some other launcher started that is neither this app's nor the installed OS service the
 * user set up on purpose. Only this one is worth a notice.
 */
export function isStrayDaemon(status: LocalDaemonStatus | null): boolean {
  return (
    (status?.state === "running" || status?.state === "starting") && status.startedBy === "other"
  );
}

/** The query's data: undefined until the controller first answers or pushes. */
const statusData = signal<LocalDaemonStatus | null | undefined>(undefined);
/** `isFetched`: the controller answered once. */
const fetched = signal(false);
let inFlight: Promise<void> | null = null;

/** `queryClient.setQueryData(LOCAL_DAEMON_STATUS_QUERY_KEY, status)`. */
export function setLocalDaemonStatusData(status: LocalDaemonStatus | null): void {
  statusData.set(status);
}

async function loadLocalDaemonStatus(): Promise<LocalDaemonStatus> {
  return (await getLocalDaemon()).status();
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

/** Read when Settings opens (`staleTimeMs: 0`: every mount asks again); the listener writes the changes the controller pushes. */
export function useLocalDaemonStatus(): () => LocalDaemonStatus | null {
  if (localDaemonAvailable()) void fetchLocalDaemonStatus();
  return () => statusData() ?? null;
}

/**
 * The server ID in the running local daemon's lock: null while none runs. The listener keeps it
 * current, so the many readers never fetch again on mount (`staleTimeMs: 60_000`,
 * `refetchOnMount: false`): only the first read fetches.
 */
export function useLocalDaemonReportedId(): () => string | null {
  if (localDaemonAvailable() && !fetched() && statusData() === undefined) void fetchLocalDaemonStatus();
  return () => {
    const data = statusData();
    return data?.state === "running" ? data.serverId : null;
  };
}
