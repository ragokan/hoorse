import { type JSX, View } from "nsh";
import { MenuHeader, WorkspaceUnreachable } from "../../app";
import { Button, Spinner, UiText } from "../../ui";
import type { WorkspaceRouteState } from "./folder-route-state";

export interface WorkspaceRouteStateActions {
  onRetryHost: () => void;
  onManageHost: () => void;
  onDismissMissingWorkspace: () => void;
  onRetryRecoveryInspection: () => void;
}

/** `styles.emptyState`: centered, gap 3, padding x 6. */
function EmptyState(props: { testID: string; children: JSX.Element }) {
  return (
    <View class="flex-1 items-center justify-center gap-3 px-6" testID={props.testID}>
      {props.children}
    </View>
  );
}

/** `styles.textStack`: centered, gap 2, at most 520 wide. */
function TextStack(props: { children: JSX.Element }) {
  return (
    <View class="items-center gap-2" style={{ maxWidth: 520 }}>
      {props.children}
    </View>
  );
}

function Title(props: { children: string }) {
  return (
    <UiText size="base" class="text-center" testID="workspace-route-title">
      {props.children}
    </UiText>
  );
}

function Description(props: { children: string }) {
  return (
    <UiText size="base" color="foreground-muted" class="text-center">
      {props.children}
    </UiText>
  );
}

function WorkspaceConnecting(props: { hostName: string }) {
  return (
    <EmptyState testID="workspace-route-loading">
      <Spinner size="small" color="foreground-muted" />
      <TextStack>
        <Title>Loading workspace</Title>
        <Description>{props.hostName}</Description>
      </TextStack>
    </EmptyState>
  );
}

function WorkspaceEmptyState(props: { hostName: string; description?: string; onDismiss: () => void }) {
  return (
    <EmptyState testID="workspace-route-missing">
      <TextStack>
        <Title>Workspace unavailable</Title>
        <Description>{props.description ?? props.hostName}</Description>
      </TextStack>
      <View class="flex-row flex-wrap items-center justify-center gap-2">
        <Button size="sm" variant="default" leftIcon="arrow-left-to-line" onPress={props.onDismiss} testID="workspace-route-back">
          Back
        </Button>
      </View>
    </EmptyState>
  );
}

function WorkspaceRecoveryInspectionFailed(props: { error: string; onRetry: () => void; onDismiss: () => void }) {
  return (
    <EmptyState testID="workspace-route-failed">
      <TextStack>
        <Title>Couldn't check workspace</Title>
        <UiText size="base" color="destructive-text" class="text-center" leading="base" testID="workspace-route-error">
          {props.error}
        </UiText>
      </TextStack>
      <View class="flex-row flex-wrap items-center justify-center gap-2">
        <Button size="sm" variant="default" leftIcon="rotate-cw" onPress={props.onRetry} testID="workspace-route-retry">
          Retry
        </Button>
        <Button size="sm" variant="outline" leftIcon="arrow-left-to-line" onPress={props.onDismiss} testID="workspace-route-back">
          Back
        </Button>
      </View>
    </EmptyState>
  );
}

/** `renderWorkspaceRouteGate`: the view for a state that hides the folder, or nothing (ready, reconnecting). */
export function WorkspaceRouteGate(props: { state: WorkspaceRouteState; actions: WorkspaceRouteStateActions }) {
  const of = <K extends WorkspaceRouteState["kind"]>(kind: K) =>
    props.state.kind === kind ? (props.state as Extract<WorkspaceRouteState, { kind: K }>) : null;
  return (
    <>
      <If when={of("loading")}>{(state) => <WorkspaceConnecting hostName={state().hostName} />}</If>
      <If when={of("missing")}>
        {(state) => (
          <WorkspaceEmptyState
            hostName={state().hostName}
            description="This folder no longer exists."
            onDismiss={props.actions.onDismissMissingWorkspace}
          />
        )}
      </If>
      <If when={of("unreachable")}>
        {(state) => (
          <WorkspaceUnreachable
            hostName={state().hostName}
            connectionStatus={state().connectionStatus}
            lastError={state().lastError}
            onRetry={props.actions.onRetryHost}
            onManageHost={props.actions.onManageHost}
          />
        )}
      </If>
      <If when={of("recoveryInspectionFailed")}>
        {(state) => (
          <WorkspaceRecoveryInspectionFailed
            error={state().error}
            onRetry={props.actions.onRetryRecoveryInspection}
            onDismiss={props.actions.onDismissMissingWorkspace}
          />
        )}
      </If>
    </>
  );
}
/** Whether the state shows a gate in place of the folder. */
export function workspaceRouteGated(state: WorkspaceRouteState): boolean {
  return state.kind !== "ready" && state.kind !== "reconnecting";
}

/** `renderWorkspaceScreenGateShell`: the gate under a MenuHeader, on `surface0`. */
export function WorkspaceScreenGateShell(props: { children: JSX.Element }) {
  return (
    <View class="min-h-0 flex-1 bg-surface0" testID="workspace-route-gate">
      <View class="z-0 min-h-0 flex-1 flex-row items-stretch">
        <View class="min-h-0 flex-1">
          <MenuHeader />
          <View class="min-h-0 flex-1">{props.children}</View>
        </View>
      </View>
    </View>
  );
}