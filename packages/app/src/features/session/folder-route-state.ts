// What a folder route shows before its folder (the gate) from the host's connection and the folder's read.
import type { HostConnectionStatus } from "../../app";

export type WorkspaceRouteState =
  | { kind: "ready" }
  | {
      kind: "reconnecting";
      hostName: string;
      connectionStatus: Exclude<HostConnectionStatus, "online">;
      lastError: string | null;
    }
  | {
      kind: "unreachable";
      hostName: string;
      connectionStatus: Exclude<HostConnectionStatus, "online">;
      lastError: string | null;
    }
  | { kind: "loading"; hostName: string }
  | { kind: "missing"; hostName: string }
  | { kind: "recoveryInspectionFailed"; hostName: string; error: string };

/** Native read outcomes replace removed workspace hydration and worktree-recovery entities. */
export function resolveWorkspaceRouteState(input: {
  hostName: string;
  connectionStatus: HostConnectionStatus;
  lastError: string | null;
  dataAvailable: boolean;
  loading: boolean;
  missing: boolean;
  error: string | null;
}): WorkspaceRouteState {
  if (input.dataAvailable && !input.missing) {
    if (input.connectionStatus === "online") return { kind: "ready" };
    return {
      kind: "reconnecting",
      hostName: input.hostName,
      connectionStatus: input.connectionStatus,
      lastError: input.lastError,
    };
  }
  if (input.connectionStatus !== "online")
    return {
      kind: "unreachable",
      hostName: input.hostName,
      connectionStatus: input.connectionStatus,
      lastError: input.lastError,
    };
  if (input.missing) return { kind: "missing", hostName: input.hostName };
  if (input.loading) return { kind: "loading", hostName: input.hostName };
  if (input.error) return { kind: "recoveryInspectionFailed", hostName: input.hostName, error: input.error };
  return { kind: "missing", hostName: input.hostName };
}