// Opening an agent's main conversation marks it read: `trustme.agent.read` when it is shown, and again when a new
// answer lands while it is still shown (the daemon's unread count rises and the person is looking at it).
import { cleanup, effect } from "nsh";
import { registerService, route } from "../../app";
import { useCore, type HostStore } from "../../core";
import { trustmeAgents } from "../agents/store";

function AgentReadService() {
  const core = useCore();
  const inFlight = new Set<string>();
  const releases = new Map<string, () => void>();
  let shown: string | null = null;
  cleanup(() => {
    for (const release of releases.values()) release();
    releases.clear();
  });
  const hold = (host: HostStore) => {
    if (!releases.has(host.id)) releases.set(host.id, trustmeAgents(host).retain());
  };
  effect(() => {
    const now = route();
    const host = now.kind === "session" ? core.host(now.hostId) : undefined;
    if (!host || now.kind !== "session") {
      shown = null;
      return;
    }
    hold(host);
    const store = trustmeAgents(host);
    const agent = (store.data() ?? []).find((entry) => entry.mainSessionId === now.sessionId);
    if (!agent) return;
    const key = host.id + ":" + agent.directory;
    const first = shown !== key;
    shown = key;
    if ((!first && agent.activity.unread === 0) || inFlight.has(key)) return;
    inFlight.add(key);
    void store
      .read(agent.directory)
      .catch((error: unknown) => console.warn("[trustme] could not mark the agent read", error))
      .finally(() => inFlight.delete(key));
  });
  return null;
}

export function registerAgentRead(): () => void {
  return registerService(() => <AgentReadService />);
}
