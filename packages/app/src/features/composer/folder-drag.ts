// A file dragged from the Files tree into the composer: the payload (the `dragValue` of the tree's row) and
// the attachment it names, resolved by the composer's drop sink with `resolveFolderFileDrop`'s host+folder check.
import type { FolderFileSelection } from "../../core";

export interface FolderFileDragPayload {
  version: 1;
  serverId: string;
  folderId: string;
  attachment: { kind: "folder_file"; path: string; selection: FolderFileSelection };
}

export function createFolderFileDragPayload(input: {
  serverId: string;
  folderId: string;
  path: string;
  selection?: FolderFileSelection;
}): FolderFileDragPayload {
  return {
    version: 1,
    serverId: input.serverId,
    folderId: input.folderId,
    attachment: {
      kind: "folder_file",
      path: input.path.trim().replace(/^\.\//, ""),
      selection: input.selection ?? { kind: "whole_file" },
    },
  };
}

/** The payload's attachment when it names this composer's host and folder, else null. */
export function resolveFolderFileDrop(
  payload: FolderFileDragPayload,
  target: { serverId: string; folderId: string },
): FolderFileDragPayload["attachment"] | null {
  return payload.serverId === target.serverId && payload.folderId === target.folderId ? payload.attachment : null;
}
