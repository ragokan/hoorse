// The Open in Zed button at the right of the session and folder headers, with the `code` icon (the Ink & Signal
// `#i-code` chevrons). It is WorkspaceHeaderEditorSlot's default: a feature registering on the slot replaces it.
import { computed, signal, untracked, View } from "nsh";
import { hasDesktopOpenBridge, openDesktopTarget, type OpenDesktopTargetInput } from "../desktop/editors";
import { WorkspaceHeaderEditorSlot } from "../layout/slots";
import { householdChrome } from "../layout/household-chrome";
import { activeSidePanelFile, sidePanelFocus, type SidePanelScope } from "../panels/side-panel-store";
import { toast } from "../../ui";
import { editorOpenHost, type FolderFileLocation, planEditorOpen, resolveFolderFilePaths } from "./editor-plan";
import { HeaderToggleButton } from "./index";

export interface FolderEditorButtonsProps {
  hostId: string;
  /** The folder (absolute): the editor's workspace. */
  cwd: string;
  /** The file to open with the folder, at its first line. */
  activeFile?: FolderFileLocation | null;
}

/**
 * Open in Zed at the header's right edge. The desktop app opens the folder, or the active file at its
 * line, here for this Mac's own host and over SSH for another saved host. Phones, tablets and the web
 * have no way to launch an editor, so they show nothing.
 */
export function FolderEditorButtons(props: FolderEditorButtonsProps) {
  const pending = signal(false);
  const resolvedFile = computed(() => (props.activeFile ? resolveFolderFilePaths({ path: props.activeFile.path, folderRoot: props.cwd }) : null));
  const target = computed(() => {
    const cwd = props.cwd;
    if (!hasDesktopOpenBridge() || cwd.trim().length === 0 || !cwd.startsWith("/")) return null;
    const { isLocal, sshHost } = editorOpenHost(props.hostId);
    return planEditorOpen({
      editorId: "zed",
      folderDirectory: cwd,
      activeFile: props.activeFile,
      resolvedActiveFile: resolvedFile(),
      isLocalExecution: isLocal,
      sshHost,
    });
  });
  const open = (input: OpenDesktopTargetInput) => {
    if (untracked(pending)) return;
    pending.set(true);
    openDesktopTarget(input)
      .catch((error: unknown) => toast.error(error instanceof Error && error.message ? error.message : "Couldn't open the editor"))
      .finally(() => pending.set(false));
  };
  return (
    <If when={target() !== null}>
      <View class="shrink-0 flex-row items-center gap-1" testID="folder-editor-buttons">
        <HeaderToggleButton
          icon="code"
          testID="folder-open-in-zed"
          onPress={() => { const input = target(); if (input) open(input); }}
          disabled={pending()}
          tooltipLabel="Open in Zed"
          tooltipKeys={[]}
          tooltipSide="bottom"
          tooltipDelay={300}
          accessibilityLabel="Open in Zed"
        />
      </View>
    </If>
  );
}

/**
 * The slot's default: the session header opens its session's folder with the active file tab, the
 * folder screen's (no session) only while the side panel has the focus (`activeFile` is read that way).
 */
function HeaderEditorButtons(props: { scope: SidePanelScope; session: { hostId: string; sessionId: string } | null }) {
  const activeFile = () => {
    const scope = props.scope;
    if (!props.session && sidePanelFocus(scope) !== "panel") return null;
    return activeSidePanelFile(scope);
  };
  return <FolderEditorButtons hostId={props.scope.hostId} cwd={props.scope.folder} activeFile={activeFile()} />;
}

// Trustme's household chats have no editor button (their chrome sets codingTools false).
WorkspaceHeaderEditorSlot.register((props) =>
  householdChrome().codingTools ? <HeaderEditorButtons scope={props.scope} session={props.session} /> : null,
);