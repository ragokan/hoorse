// Per-host Trustme agents: one retained read over the app's ext resource, refreshed by `trustme.agents.changed`.
import type { HostStore } from "../../core";
import { ExtResource, HostResources, hostKept, perHost } from "../../core/ext";
import { markAgentRead, openAgentMain, readAgentsList, shareAgent } from "./rpc";
import { sameDirectory, type AgentView, type ShareAgentInput } from "./types";

export const AGENTS_CHANGED_EVENT = "trustme.agents.changed";

export class TrustmeAgentsStore {
  private readonly resource: ExtResource<AgentView[]>;
  private readonly binding: HostResources;

  constructor(readonly host: HostStore) {
    this.resource = new ExtResource<AgentView[]>("trustme-agents", (signal) => readAgentsList(host.api, this.data(), signal), hostKept(host, "trustme-agents"));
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

  /** The visible agent of a folder, or undefined (tracked). */
  find(directory: string | undefined): AgentView | undefined {
    if (!directory) return undefined;
    return this.data()?.find((agent) => sameDirectory(agent.directory, directory));
  }

  /** `trustme.agent.share`: saves the rule, then shows the daemon's agent. */
  async share(input: ShareAgentInput): Promise<AgentView> {
    const agent = await shareAgent(this.host.api, input);
    this.put(agent);
    return agent;
  }

  /** `trustme.agent.main`: the main conversation, created on first open; remembers its id. */
  async main(directory: string): Promise<string> {
    const sessionId = await openAgentMain(this.host.api, directory);
    this.resource.patch((agents) => agents.map((agent) => (sameDirectory(agent.directory, directory) ? { ...agent, mainSessionId: sessionId } : agent)));
    return sessionId;
  }

  /** `trustme.agent.read`: the caller has seen the main conversation; its unread count drops at once. */
  async read(directory: string): Promise<void> {
    await markAgentRead(this.host.api, directory);
    this.resource.patch((agents) =>
      agents.map((agent) =>
        sameDirectory(agent.directory, directory) && agent.activity.unread > 0 ? { ...agent, activity: { ...agent.activity, unread: 0 } } : agent,
      ),
    );
  }

  private put(agent: AgentView) {
    this.resource.patch((agents) =>
      agents.some((current) => sameDirectory(current.directory, agent.directory))
        ? agents.map((current) => (sameDirectory(current.directory, agent.directory) ? agent : current))
        : [...agents, agent],
    );
  }
}

/** One store per host store. */
export const trustmeAgents = perHost((host: HostStore) => new TrustmeAgentsStore(host));
