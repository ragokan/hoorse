import { mcpError, type McpActionState } from "./state";

type McpAction = () => Promise<unknown>;
export function createMcpActions() {
  let state: Readonly<Record<string, McpActionState>> = {};
  let closed = false;
  const lastActions = new Map<string, McpAction>();
  const listeners = new Set<() => void>();
  function publish(key: string, action: McpActionState) {
    if (closed) return;
    state = { ...state, [key]: action };
    listeners.forEach((listener) => listener());
  }
  const model = {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    close() {
      closed = true;
      listeners.clear();
      lastActions.clear();
    },
    reset(key: string) {
      if (closed || state[key]?.status === "pending") return;
      lastActions.delete(key);
      publish(key, { status: "idle" });
    },
    async retry(key: string): Promise<boolean> {
      const action = lastActions.get(key);
      return action ? model.run(key, action) : false;
    },
    async run(key: string, action: McpAction, retryAction = action): Promise<boolean> {
      if (closed || state[key]?.status === "pending") return false;
      lastActions.set(key, retryAction);
      publish(key, { status: "pending" });
      try {
        await action();
        publish(key, { status: "saved" });
        return !closed;
      } catch (error) {
        publish(key, { status: "failed", error: mcpError(error) });
        return false;
      }
    },
  };
  return model;
}
