// The folder route's screen. The shell hosts the folder's side panel
// column (Files and File tabs) beside the screen.
import { computed, resource, Text, untracked, View } from "nsh";
import {
  back,
  canGoBack,
  hostConnection,
  hostLabel,
  landingRoute,
  manageHost,
  navigate,
  retryHost,
  type ScreenProps,
  type SidePanelScope,
  useSidePanelSuppressed,
} from "../../app";
import { errorMessage, folderName, type HostStore, isFolderMissingError, projectName, useCore } from "../../core";
import { resolveWorkspaceRouteState } from "./folder-route-state";
import { WorkspaceRouteGate, type WorkspaceRouteStateActions, WorkspaceScreenGateShell, workspaceRouteGated } from "./folder-route-views";
import { WorkspaceHeader, WorkspaceHeaderMenu } from "./header";
import { provideTabCore } from "./side-chat";

/** `AgentlessChat`: what the folder shows in the chat's place. */
export const FOLDER_AGENTLESS_TEXT = "No session is working in this folder.";

/** The folder as OpenCode's `location.get` reads it (`api.folderLocation`): as spelled, and its project. */
export interface FolderIdentity {
  directory: string;
  projectID: string;
}

export interface FolderIdentityRead {
  /** undefined until answered, null when the folder is gone. */
  data: () => FolderIdentity | null | undefined;
  /** The last read's failure (not "missing"), cleared by the next answer. */
  error: () => unknown;
  refetch: () => void;
}

/**
 * `useFolderIdentity`: reads the folder while the host is connected (again on each reconnect and on
 * `refetch`). A failed read keeps the last answer; the screen shows the failure, not a stale "missing".
 */
export function readFolderIdentity(host: HostStore | undefined, directory: string): FolderIdentityRead {
  const read = resource(
    () => (host?.connected() ? { host, directory } : undefined),
    async (target, { signal }) => {
      try {
        return await target.host.api.folderLocation(target.directory, signal);
      } catch (cause) {
        // A missing folder rejects with a folder-missing error (`missingFolderAsNull`).
        if (isFolderMissingError(cause)) return null;
        throw cause;
      }
    },
  );
  return { data: read, error: read.error, refetch: read.refetch };
}

/** `useWorkspaceRouteActions`: Retry and Manage host for the host, Back for a folder that is gone. */
function workspaceRouteActions(hostId: string, refetch: () => void): WorkspaceRouteStateActions {
  return {
    onRetryHost: () => retryHost(hostId),
    onManageHost: () => manageHost(hostId),
    // The source goes back, else to the host's sessions (`/h/<host>`: New session here).
    onDismissMissingWorkspace: () => {
      if (canGoBack()) back();
      else navigate(landingRoute(hostId), { replace: true });
    },
    onRetryRecoveryInspection: refetch,
  };
}

/**
 * The route's folder: the gate (connecting, unreachable, missing, failed read) until the host has
 * resolved it, then the folder. The shell makes a new screen per host and folder, and retries the route's
 * host as the route takes focus (`useFocusedHostRetry`), so the screen has no retry of its own.
 */
export function FolderScreen(props: ScreenProps<"folder">) {
  const core = useCore();
  // The panel's session and Side chat tabs read their titles and marks through it.
  provideTabCore(core);
  const hostId = untracked(() => props.route.hostId);
  const directory = untracked(() => props.route.folder);
  const host = core.host(hostId);
  const folder = readFolderIdentity(host, directory);
  const state = computed(() => {
    const connection = hostConnection(hostId);
    const error = folder.error();
    return resolveWorkspaceRouteState({
      hostName: hostLabel(hostId),
      connectionStatus: connection?.status ?? "connecting",
      lastError: connection?.lastError ?? null,
      dataAvailable: !!folder.data(),
      loading: folder.data() === undefined && !error,
      missing: folder.data() === null && !error,
      error: error ? errorMessage(error) : null,
    });
  });
  const actions = workspaceRouteActions(hostId, folder.refetch);
  // `renderWorkspaceScreenGateShell`: the gate renders without the side panel (the panel keeps its tabs).
  useSidePanelSuppressed(() => workspaceRouteGated(state()));
  return (
    <If
      when={!workspaceRouteGated(state())}
      else={
        <WorkspaceScreenGateShell>
          <WorkspaceRouteGate state={state()} actions={actions} />
        </WorkspaceScreenGateShell>
      }
    >
      <If when={host && folder.data()}>
        {(data) => (
          <CanonicalFolderScreen
            host={host!}
            hostId={hostId}
            directory={data().directory}
            nativeDirectory={directory}
            projectID={data().projectID}
          />
        )}
      </If>
    </If>
  );
}

/** `AgentlessChat`. */
function AgentlessChat() {
  return (
    <View class="flex-1 items-center justify-center gap-3 px-6" testID="workspace-chat-agentless">
      <Text class="text-center text-foreground-muted">{FOLDER_AGENTLESS_TEXT}</Text>
    </View>
  );
}

interface CanonicalFolderScreenProps {
  host: HostStore;
  hostId: string;
  /** The folder's physical spelling, as the host resolved it. */
  directory: string;
  /** The route's spelling. */
  nativeDirectory: string;
  projectID: string;
}

/**
 * `CanonicalFolderScreen`: the workspace header over the folder's chat column, which says no session
 * works here.
 */
function CanonicalFolderScreen(props: CanonicalFolderScreenProps) {
  const project = () =>
    props.host.projects().find((entry) => entry.id === props.projectID || entry.previousProjectIDs?.includes(props.projectID) === true);
  const name = () => {
    const found = project();
    return found && found.canonical === props.directory ? projectName(found) : folderName(props.nativeDirectory);
  };
  // The shell's side panel scope for a folder route is the route's folder.
  const scope = computed((): SidePanelScope => ({ hostId: props.hostId, folder: props.nativeDirectory, sessionId: null }));
  return (
    <View class="min-h-0 flex-1 bg-surface-folder" testID="folder-screen">
      <View class="min-h-0 flex-1">
        <WorkspaceHeader
          testID="folder-header"
          hostId={props.hostId}
          title={name()}
          subtitle={folderName(props.directory)}
          scope={scope()}
          session={null}
          menu={<WorkspaceHeaderMenu hostId={props.hostId} directory={() => props.directory} pathLabel="Folder path" branchLabel="Branch name" />}
        />
        <View class="min-h-0 flex-1">
          <View class="relative min-h-0 flex-1 bg-surface0">
            <AgentlessChat />
          </View>
        </View>
      </View>
    </View>
  );
}