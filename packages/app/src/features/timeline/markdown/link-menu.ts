// The Mac's link menu in a reply (TextView `contextMenu`, set in markdown.tsx): the actions the Files menu offers on a
// file (file-actions-menu.tsx: the copies and Reveal in Finder) and the header's Open in Zed (editor-plan.ts), on the file
// a link names. Each is the existing action; nothing here opens or copies anything itself.
import type { TextViewMenuItem } from "nsh/base";
import { editorOpenHost, openDesktopTarget, planEditorOpen, type SidePanelScope } from "../../../app";
import { toast } from "../../../ui";
import { fileActions, folderFileActions } from "../../files/components/file-actions-menu";
import type { InlinePathTarget } from "./file-links";

const FILES_MENU_ACTIONS = new Set(["copy-path", "copy-relative-path", "reveal"]);

export interface LinkFileAction {
  id: string;
  label: string;
  run: () => void;
}

/** What the menu offers on `target`, a file of the session's folder (or a path under `~`): the actions its host and platform allow. */
export function linkFileActions(scope: SidePanelScope, target: Pick<InlinePathTarget, "path" | "lineStart">): LinkFileAction[] {
  const files = fileActions({ ...folderFileActions(scope, target.path, { kind: "file", pathOrigin: "link" }), fileKind: "file" }).flatMap(
    ({ key, label, onSelect }) => (FILES_MENU_ACTIONS.has(key) && onSelect ? [{ id: key, label, run: onSelect }] : []),
  );
  const { isLocal, sshHost } = editorOpenHost(scope.hostId);
  const input = planEditorOpen({ editorId: "zed", folderDirectory: scope.folder, activeFile: target, isLocalExecution: isLocal, sshHost });
  if (!input) return files;
  const run = () =>
    void openDesktopTarget(input).catch((cause: unknown) => toast.error(cause instanceof Error && cause.message ? cause.message : "Couldn't open the editor"));
  return [...files, { id: "open-in-zed", label: "Open in Zed", run }];
}

/**
 * NSH's two link items and the file actions, as `contextMenu` lists them. Which actions there are does not depend on the file.
 * The file actions show over paths and `file:` links only: plain text and web links keep the system menu (`linkSchemes`).
 */
export function linkMenuItems(scope: SidePanelScope): TextViewMenuItem[] {
  const files = linkFileActions(scope, { path: "file" }).map(({ id, label }) => ({ id, label, linkSchemes: ["path", "file"] }));
  return [{ id: "openLink" }, { id: "copyLink" }, ...files];
}
