// The Automations screen: a host's experimental automations (native
// `/api/experimental/automation`: list, get, create, pause, resume, delete). Lists are read on
// demand and after every change (OpenCode publishes no automation events; the app refetches on
// focus).
import { isOpenCodeAutomationsDisabled } from "@hoorse/protocol/opencode/index";
import { ApiError } from "../../api";
import type { HostStore } from "../../stores/host-store";
import { hostHasPermission } from "../daemon";
import { ExtResource, HostResources, hostKept, perHost, type Retainable } from "../resource";
import type { AutomationInfo } from "@opencode/client";

export const AUTOMATION_PATH = "/api/experimental/automation";

/** Pause, resume and delete need `automation.manage` (tracked). */
export function canManageAutomation(host: HostStore): boolean {
  return hostHasPermission(host, "automation.manage");
}

/** OpenCode refused because `experimental.automations` is off (a ForbiddenError with its message). */
export function isAutomationsDisabled(error: unknown): boolean {
  if (isOpenCodeAutomationsDisabled(error)) return true;
  return error instanceof ApiError && isOpenCodeAutomationsDisabled(error.data);
}

export interface AutomationHostState {
  serverId: string;
  connected: boolean;
  /** The link status: `idle`, `connecting`, `online`, `offline`, `error`. */
  connectionStatus: string;
}

/** Across hosts: the rows, per-host errors and the screen's load state (data.ts). */
export function automationListView<Host extends AutomationHostState>(
  hosts: readonly Host[],
  queries: readonly { data?: AutomationInfo[]; error: unknown; isPending: boolean }[],
) {
  const rows: { host: Host; automation: AutomationInfo }[] = [];
  const hostErrors: { host: Host; error: unknown }[] = [];
  let waiting = false;
  let connected = 0;
  queries.forEach((query, index) => {
    const host = hosts[index]!;
    if (!host.connected) {
      if (["idle", "connecting", "online"].includes(host.connectionStatus)) waiting = true;
      return;
    }
    connected++;
    for (const automation of query.data ?? []) rows.push({ automation, host });
    if (query.error) hostErrors.push({ host, error: query.error });
    else if (query.isPending) waiting = true;
  });
  let loadState: "ready" | "loading" | "offline" | "error" | "empty" = "empty";
  if (rows.length) loadState = "ready";
  else if (waiting) loadState = "loading";
  else if (!connected && hosts.length) loadState = "offline";
  else if (connected > 0 && hostErrors.length === connected) loadState = "error";
  return { rows, hostErrors, loadState };
}

/** A list read: its state, and `retain` to keep it live while shown. */
export class AutomationList implements Retainable {
  constructor(
    readonly resource: ExtResource<AutomationInfo[]>,
    private readonly binding: HostResources,
  ) {}
  readonly state = () => this.resource.state();
  readonly data = () => this.resource.data();
  readonly phase = () => this.resource.phase();
  readonly error = () => this.resource.error();
  retain(): () => void {
    return this.binding.retain();
  }
  refresh() {
    return this.resource.refresh();
  }
}

/** One host's automations. */
export class HostAutomations {
  private readonly lists = new Map<string, { resource: ExtResource<AutomationInfo[]>; binding: HostResources }>();

  constructor(readonly host: HostStore) {}

  private entry(sessionID?: string) {
    const key = sessionID ?? "all";
    let entry = this.lists.get(key);
    if (!entry) {
      // A host-wide read already omits disabled Locations; it does not depend on session catalogs.
      const resource = new ExtResource<AutomationInfo[]>(`automations:${key}`, (signal) =>
        this.host.api
          .native<{ data: AutomationInfo[] }>("GET", AUTOMATION_PATH, {
            ...(sessionID ? { query: { sessionID } } : {}),
            signal,
          })
          .then((reply) => reply.data),
        // The host-wide list is the one the device keeps: the Dashboard's Coming up and Today.
        sessionID ? undefined : hostKept(this.host, "automations"),
      );
      entry = { resource, binding: new HostResources(this.host, [resource]) };
      this.lists.set(key, entry);
    }
    return entry;
  }

  /** The list (all, or one creating session's); retain it while shown. */
  list(sessionID?: string): AutomationList {
    const { resource, binding } = this.entry(sessionID);
    return new AutomationList(resource, binding);
  }

  /** Re-reads every list read so far (the app's `invalidateQueries(automationKey)`). */
  refresh(): Promise<void> {
    return Promise.all([...this.lists.values()].map(({ resource }) => resource.refresh())).then(() => {});
  }

  /** The detail read (`GET …/{id}`). */
  async get(automationID: string, signal?: AbortSignal): Promise<AutomationInfo> {
    const { data } = await this.host.api.native<{ data: AutomationInfo }>("GET", `${AUTOMATION_PATH}/${automationID}`, { signal });
    return data;
  }

  private async change(automationID: string, operation: "pause" | "resume" | "delete") {
    if (!canManageAutomation(this.host)) throw new Error("Cannot manage automations on this host");
    try {
      if (operation === "delete") await this.host.api.native("DELETE", `${AUTOMATION_PATH}/${automationID}`);
      else await this.host.api.native("POST", `${AUTOMATION_PATH}/${automationID}/${operation}`);
    } finally {
      void this.refresh();
    }
  }

  pause(automationID: string) {
    return this.change(automationID, "pause");
  }
  resume(automationID: string) {
    return this.change(automationID, "resume");
  }
  remove(automationID: string) {
    return this.change(automationID, "delete");
  }
}

/** The shared automations of a host. */
export const hostAutomations = perHost((host: HostStore) => new HostAutomations(host));
