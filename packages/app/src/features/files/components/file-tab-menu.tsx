// A file tab's actions, the file's shared ones (useFolderFileActions) in the one file
// actions menu that Files uses too. The tab's context menu ids start `file-tab`, the compact sheet's
// `file-sheet`.
import type { SidePanelScope } from "../../../app";
import { useCore } from "../../../core";
import { hasHomePathPrefix } from "../logic/paths";
import { FileActionMenuItems, fileActions, folderFileActions } from "./file-actions-menu";

export function FileTabMenuItems(props: { scope: SidePanelScope; path: string; testIDPrefix?: string }) {
  const host = useCore().host(props.scope.hostId);
  return (
    <FileActionMenuItems
      actions={fileActions({
        ...folderFileActions(props.scope, props.path, {
          kind: "file",
          // Files escapes literal tildes before creating a tab.
          pathOrigin: hasHomePathPrefix(props.path) ? "link" : undefined,
          host,
        }),
        fileKind: "file",
      })}
      testIDPrefix={props.testIDPrefix ?? "file-tab"}
    />
  );
}
