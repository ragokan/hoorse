// Registers the Files feature into the shell (src/app/README.md): the Files tab kind (the
// explorer) and the file tab kind (the read-only viewer). Call `registerFilesFeature()` once at
// startup; it returns a function that removes the registrations.
import { openInSidePanel, registerPanelTabKind, revealInFilesCommand, type SidePanelScope } from "../../app";
import { FileExplorerPane } from "./components/FileExplorerPane";
import { FilePane, type FileTarget } from "./components/file-pane";
import { showHiddenCharacters } from "@hoorse/protocol/hidden-characters";
import { escapeExplorerPath } from "./logic/paths";
import { loadExplorerPrefs, requestReveal } from "./state/explorer";

/** The file tab's label: the path's last segment (workspace-tab-presentation.tsx ResourcePresentation). */
export function fileTabTitle(path: string): string {
  return showHiddenCharacters(path.split("/").filter(Boolean).pop() ?? path);
}

/** Opens a folder file (folder-relative) from Files: into the preview tab (file-explorer-pane onOpenFile). */
export function openFileFromExplorer(scope: SidePanelScope, path: string): void {
  openInSidePanel({ scope, target: { kind: "file", path: escapeExplorerPath(path) }, preview: true });
}

export function registerFilesFeature(): () => void {
  void loadExplorerPrefs();
  const offFiles = registerPanelTabKind<{ kind: "files" }>({
    kind: "files",
    title: () => "Files",
    icon: () => "files",
    tooltip: () => "Browse workspace files",
    render: (props) => (
      <FileExplorerPane scope={props.scope} active={props.active} onOpenFile={(path) => openFileFromExplorer(props.scope, path)} />
    ),
  });
  const offFile = registerPanelTabKind<FileTarget>({
    kind: "file",
    title: (target) => fileTabTitle(target.path),
    icon: () => "file",
    tooltip: (target) => showHiddenCharacters(target.path),
    // panelResourceKey: one tab per file; a line target retargets it.
    resourceKey: (target) => target.path,
    render: (props) => <FilePane scope={props.scope} target={props.target} active={props.active} />,
  });
  // files.reveal (file-explorer/reveal-request.ts revealInFiles): the tree consumes the request once the
  // Files tab shows; the shell's revealInFilesTab opens the tab and the column.
  const offReveal = revealInFilesCommand.handle(({ scope, path, expand }) => {
    requestReveal(scope, path === "" ? "." : path, expand);
  });
  return () => {
    offReveal();
    offFiles();
    offFile();
  };
}