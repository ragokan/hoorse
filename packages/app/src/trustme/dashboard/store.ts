// Per-host dashboard agents: one retained read of `trustme.agents.list`, refreshed by `trustme.agents.changed`.
import type { HostStore } from "../../core";
import { ExtResource, HostResources, perHost } from "../../core/ext";
import { AGENTS_CHANGED_EVENT } from "../agents/store";
import { markAgentRead, readDashboardAgents, type DashboardAgent } from "./agents";

export class DashboardAgents {
  private readonly resource: ExtResource<DashboardAgent[]>;
  private readonly binding: HostResources;

  constructor(readonly host: HostStore) {
    this.resource = new ExtResource<DashboardAgent[]>("trustme-dashboard-agents", (signal) =>
      readDashboardAgents(host.api, signal),
    );
    this.binding = new HostResources(host, [this.resource], { events: new Set([AGENTS_CHANGED_EVENT]) });
  }

  readonly state = () => this.resource.state();
  readonly data = () => this.resource.data();

  retain(): () => void {
    return this.binding.retain();
  }

  refresh(): Promise<void> {
    return this.resource.refresh();
  }

  /** Marks the agent's conversation read on the daemon, then clears its unread count here (the daemon's refetch confirms). */
  async markRead(directory: string): Promise<void> {
    await markAgentRead(this.host.api, directory);
    this.resource.patch((agents) =>
      agents.map((agent) =>
        agent.directory === directory ? { ...agent, activity: { ...agent.activity, unread: 0 } } : agent,
      ),
    );
  }
}

/** One store per host store. */
export const dashboardAgents = perHost((host: HostStore) => new DashboardAgents(host));
