// What a session or folder screen shows while its host cannot be reached, with Retry and Manage host.
// The session screen's `SessionUnavailable` (panels/agent-panel.tsx) shows it for an offline or failed
// host; the folder screen's route gate for its "unreachable" state.
import { View, type JSX } from "nsh";
import { Button, Spinner, TooltipContent, UiText } from "../../ui";
import { shellHosts, type HostConnectionState, type HostConnectionStatus } from "../hosts";
import { navigate } from "../navigation/router";

/** utils/daemons.ts formatConnectionStatus. */
export function formatConnectionStatus(status: HostConnectionStatus): string {
  switch (status) {
    case "online":
      return "Online";
    case "connecting":
      return "Connecting";
    case "offline":
      return "Offline";
    case "error":
      return "Error";
    case "idle":
      return "Idle";
  }
}

/** The host's settings page (buildSettingsHostRoute): Manage host. */
export function manageHost(hostId: string): void {
  navigate({ kind: "settings", page: "hosts", hostId });
}

/** The host's connection (reactive), or null when the shell's hosts cannot say (`ShellHosts.connection`). */
export function hostConnection(hostId: string): HostConnectionState | null {
  return shellHosts().connection?.(hostId) ?? null;
}

/** Reconnects the host now (`ShellHosts.retryHost`). */
export function retryHost(hostId: string): void {
  shellHosts().retryHost?.(hostId);
}

/** The host's name for people (`ShellHosts.hostLabel`, else the id). */
export function hostLabel(hostId: string): string {
  return shellHosts().hostLabel?.(hostId) ?? hostId;
}

/** Whether the screen should show `WorkspaceUnreachable` (agent-panel.tsx): offline, or failed. */
export function hostUnreachable(hostId: string): boolean {
  const status = hostConnection(hostId)?.status;
  return status === "offline" || status === "error";
}

function title(hostName: string, status: HostConnectionStatus): string {
  if (status === "connecting" || status === "idle") return "Connecting";
  if (status === "offline") return `${hostName} is offline`;
  return `Cannot reach ${hostName}`;
}

export interface WorkspaceUnreachableProps {
  hostName: string;
  connectionStatus: HostConnectionStatus;
  lastError?: string | null;
  onRetry: () => void;
  onManageHost: () => void;
  testID?: string;
}

/**
 * The view itself: a spinner while connecting, the title, the host status and the last error (three
 * lines, the whole text in a tooltip), and Retry and Manage host once the host is offline or failed.
 */
export function WorkspaceUnreachable(props: WorkspaceUnreachableProps): JSX.Element {
  const connecting = () => props.connectionStatus === "connecting" || props.connectionStatus === "idle";
  const canRetry = () => props.connectionStatus === "offline" || props.connectionStatus === "error";
  return (
    <View class="flex-1 items-center justify-center gap-3 px-6" testID={props.testID ?? "workspace-unreachable"}>
      <If when={connecting()}>
        <Spinner size="small" color="foreground-muted" />
      </If>
      <View class="items-center gap-2" style={{ maxWidth: 520 }}>
        <UiText size="base" class="text-center" testID="workspace-unreachable-title">
          {title(props.hostName, props.connectionStatus)}
        </UiText>
        <UiText size="base" color="foreground-muted" class="text-center">
          {connecting() ? props.hostName : `Host status: ${formatConnectionStatus(props.connectionStatus)}`}
        </UiText>
        <If when={props.lastError}>
          {(error) => (
            <View tooltip={<TooltipContent label={error()} offset={8} maxWidth={420} />}>
              <UiText size="base" color="destructive-text" class="text-center" leading="base" numberOfLines={3} testID="workspace-unreachable-error">
                {error()}
              </UiText>
            </View>
          )}
        </If>
      </View>
      <If when={canRetry()}>
        <View class="flex-row flex-wrap items-center justify-center gap-2">
          <Button size="sm" variant="default" leftIcon="rotate-cw" onPress={props.onRetry} testID="workspace-unreachable-retry">
            Retry
          </Button>
          <Button size="sm" variant="outline" leftIcon="settings" onPress={props.onManageHost} testID="workspace-unreachable-manage-host">
            Manage host
          </Button>
        </View>
      </If>
    </View>
  );
}

/** `WorkspaceUnreachable` for a host by id, from the shell's hosts: Retry reconnects, Manage host opens its settings. */
export function HostUnreachable(props: { hostId: string; testID?: string }): JSX.Element {
  const state = () => hostConnection(props.hostId) ?? { status: "offline" as const, lastError: null };
  return (
    <WorkspaceUnreachable
      hostName={hostLabel(props.hostId)}
      connectionStatus={state().status}
      lastError={state().lastError}
      onRetry={() => retryHost(props.hostId)}
      onManageHost={() => manageHost(props.hostId)}
      testID={props.testID}
    />
  );
}