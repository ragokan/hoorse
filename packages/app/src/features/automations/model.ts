// The screen's view of hosts and lists (`AutomationHost`, `useAutomationList`), over src/core/ext's
// `hostAutomations`.
import { errorMessage, type HostStore } from "../../core";
import { automationListView, hostAutomations, type AutomationInfo } from "../../core/ext";
import { hostLabel } from "../hosts";

export type StatusFilter = "runnable" | "ended";

/** A host as the screen shows it (AutomationHost). Tracked. */
export interface AutomationHost {
  store: HostStore;
  serverId: string;
  serverName: string;
  connected: boolean;
  connectionStatus: string;
}

export interface AutomationRow {
  host: AutomationHost;
  automation: AutomationInfo;
}

export function automationHost(store: HostStore): AutomationHost {
  return {
    store,
    serverId: store.id,
    serverName: hostLabel(store),
    connected: store.connected(),
    connectionStatus: store.link.status(),
  };
}

/** Each host's list read as a react-query result (`data`, `error`, `isPending`). Tracked. */
export function listQuery(host: HostStore, sessionID?: string) {
  const state = hostAutomations(host).list(sessionID).state();
  return {
    data: state.data,
    error: state.phase === "error" ? state.error : null,
    isPending: state.data === undefined && state.phase !== "error",
  };
}

/** Rows, host errors and the load state across `hosts` (useAutomationList). Tracked. */
export function automationList(hosts: readonly AutomationHost[], sessionID?: string) {
  return automationListView(
    hosts,
    hosts.map((host) => listQuery(host.store, sessionID)),
  );
}

/** Keeps every host's list live; returns the release (the screen's queries while focused). */
export function retainLists(hosts: readonly HostStore[], sessionID?: string): () => void {
  const releases = hosts.map((host) => hostAutomations(host).list(sessionID).retain());
  return () => releases.forEach((release) => release());
}

/** Re-reads the shown hosts' lists (`refetch`). */
export function refreshLists(hosts: readonly HostStore[], sessionID?: string): Promise<void> {
  return Promise.all(hosts.filter((host) => host.connected()).map((host) => hostAutomations(host).list(sessionID).refresh())).then(
    () => {},
  );
}

/**
 * After an automation change, re-reads the automatic Claude resumes of the session it belongs to. The
 * source's store re-reads every shown session's after each `experimental.automation.*` mutation, done or
 * failed (opencode/index.ts `mutate`); only the automation's own session can count it as a resume
 * (`activePoolResumeRows`), and a read nobody shows reads nothing.
 */
export function refreshPoolResume(host: HostStore, sessionID: string | undefined): void {
  if (sessionID) void host.poolResume(sessionID).refresh();
}

export function errorText(error: unknown, fallback: string): string {
  return error instanceof Error ? errorMessage(error) : fallback;
}