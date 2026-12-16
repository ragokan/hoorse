// The one file action menu the file tab and Files share. Its items
// in groups (open, reference) with a separator between groups, 14 pt glyphs (muted), an unavailable
// action disabled with its reason under it. Files only reads, so the menu has no create, rename,
// duplicate or delete.
import { Icon, MenuItem, MenuSeparator, toast, type IconName } from "../../../ui";
import {
  canDownloadFiles,
  downloadFile,
  hasDesktopOpenBridge,
  isLocalHost,
  openPathInDefaultApp,
  revealPathInFinder,
  type SidePanelScope,
} from "../../../app";
import { householdChrome } from "../../../app/layout/household-chrome";
import type { HostStore } from "../../../core";
import { resolveExplorerActionPaths, resolveFilePreviewReadTarget } from "../logic/paths";
import { copyText } from "../state/host-actions";
import { revealInFiles } from "../state/explorer";

type FileActionGroup = "open" | "reference";

export interface FileAction {
  key: string;
  group: FileActionGroup;
  label: string;
  icon: IconName;
  onSelect?: () => void;
  unavailableMessage?: string;
}

export interface SharedFileActions {
  onCopyPath?: () => void;
  onCopyRelativePath?: () => void;
  onRevealInFiles?: () => void;
  onReveal?: () => void;
  revealTargetName?: string;
  onOpenInDefaultApp?: () => void;
  onDownload?: () => void;
}

export interface FileActionsInput extends SharedFileActions {
  fileKind: "file" | "directory";
  fileExists?: boolean;
  onOpenFile?: () => void;
  /** Offered for a folder: Open in Zed. */
  onOpenInZed?: () => void;
  onAddToChat?: () => void;
  onCollapseFolder?: () => void;
}

/** ContextMenuContent width 240 (FileActionsContextMenuContent). */
export const FILE_ACTIONS_MENU_WIDTH = 240;

function makeAction(
  key: string,
  group: FileActionGroup,
  label: string,
  icon: IconName,
  onSelect?: () => void,
  unavailableMessage?: string,
): FileAction | null {
  if (!onSelect && !unavailableMessage) return null;
  return { key, group, label, icon, onSelect, unavailableMessage };
}

/** The menu's actions in display order. */
export function fileActions(input: FileActionsInput): FileAction[] {
  const availableFile = input.fileKind === "file" && (input.fileExists ?? true);
  return [
    makeAction("collapse-folder", "open", "Collapse folder", "folder-minus", input.onCollapseFolder),
    availableFile ? makeAction("open-file", "open", "Open file", "file-text", input.onOpenFile) : null,
    // Trustme's household chats have no Open in Zed (their chrome sets codingTools false).
    input.fileKind === "directory" && householdChrome().codingTools
      ? makeAction("open-in-zed", "open", "Open in Zed", "external-link", input.onOpenInZed)
      : null,
    availableFile ? makeAction("open-in-default-app", "open", "Open in default app", "external-link", input.onOpenInDefaultApp) : null,
    makeAction("reveal-in-files", "reference", "Reveal in Files", "list-tree", input.onRevealInFiles),
    makeAction("copy-path", "reference", "Copy path", "copy", input.onCopyPath),
    makeAction("copy-relative-path", "reference", "Copy relative path", "copy", input.onCopyRelativePath),
    input.revealTargetName ? makeAction("reveal", "reference", `Reveal in ${input.revealTargetName}`, "folder-open", input.onReveal) : null,
    availableFile ? makeAction("download", "reference", "Download", "download", input.onDownload) : null,
    availableFile ? makeAction("add-to-chat", "reference", "Add to chat", "message-square-plus", input.onAddToChat) : null,
  ].filter((action): action is FileAction => action !== null);
}

export function FileActionMenuItems(props: { actions: FileAction[]; testIDPrefix?: string }) {
  return (
    <>
      {props.actions.map((action, index) => (
        <>
          {index > 0 && props.actions[index - 1]?.group !== action.group ? <MenuSeparator /> : null}
          <MenuItem
            label={action.label}
            leading={<Icon name={action.icon} size={14} color="foreground-muted" />}
            disabled={Boolean(action.unavailableMessage)}
            description={action.unavailableMessage}
            onSelect={() => action.onSelect?.()}
            testID={props.testIDPrefix ? `${props.testIDPrefix}-${action.key}` : undefined}
          />
        </>
      ))}
    </>
  );
}

function guarded(action: () => Promise<unknown>, fallback: string) {
  return () => {
    void action().catch((error: unknown) => toast.error(error instanceof Error && error.message ? error.message : fallback));
  };
}

/**
 * Actions on a path in the folder (useFolderFileActions). Only the scope's own Files tab can receive
 * a reveal; Finder and the default app need the host on this Mac (the app's desktop file bridge): iOS and
 * Android have neither, so the menu there has the copies, Reveal in Files and Add to chat.
 */
export function folderFileActions(
  scope: SidePanelScope,
  path: string,
  options: {
    kind: "file" | "directory";
    exists?: boolean;
    inTree?: boolean;
    pathOrigin?: "folder" | "link";
    /** The scope's host, which Download reads the file from (no Download without it). */
    host?: HostStore;
  },
): SharedFileActions {
  const root = scope.folder;
  const exists = options.exists ?? true;
  const { absolute, relative } = resolveExplorerActionPaths({ path, root, pathOrigin: options.pathOrigin });
  // Finder only where `hasDesktopOpenBridge()` (the Mac app with windows,
  // by the platform contract: not a browser page or a phone, even when a headless phone run's runtime is a Mac)
  // and for the local daemon's paths.
  const local = hasDesktopOpenBridge() && isLocalHost(scope.hostId);
  const isFile = options.kind === "file" && exists;
  const file = { hostId: scope.hostId, path: absolute };
  return {
    onCopyPath: guarded(() => copyText(absolute), "Could not copy the path"),
    onCopyRelativePath: relative ? guarded(() => copyText(relative), "Could not copy the relative path") : undefined,
    onRevealInFiles: relative && exists && !options.inTree ? () => revealInFiles(scope, relative) : undefined,
    onReveal: local && exists ? guarded(() => revealPathInFinder(file), "Could not reveal the path") : undefined,
    revealTargetName: local ? "Finder" : undefined,
    onOpenInDefaultApp: local && isFile ? guarded(() => openPathInDefaultApp(file), "Could not open the file") : undefined,
    onDownload: isFile && options.host && canDownloadFiles() ? fileDownloader(options.host, absolute, root) : undefined,
  };
}

/**
 * Downloads the file: it is read from the host by its preview read target and saved by the app's download
 * service (~/Downloads on the Mac, the share sheet on phones).
 */
export function fileDownloader(host: HostStore, path: string, root: string): (() => void) | undefined {
  const target = resolveFilePreviewReadTarget({ path, folderRoot: root });
  if (!target) return undefined;
  const fileName = path.split(/[\\/]/).pop() ?? path;
  return () =>
    void downloadFile({
      fileName,
      read: (maxBytes, onProgress) => host.files.read(target.cwd, target.path, maxBytes, onProgress),
    });
}
