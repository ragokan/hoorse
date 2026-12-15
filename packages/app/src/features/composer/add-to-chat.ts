// The composer's side of Add to chat (src/app README "Add to chat: composer.add-file"):
// the folder file (whole or a line range) is read through the host's folder service and added to the
// session's draft, whether or not its composer is mounted; a mounted composer then takes the focus.
import { untracked } from "nsh";
import { addToChatCommand, type AddToChatRequest, type SessionRef } from "../../app";
import type { Core } from "../../core";
import { draftForAttachment } from "./draft";

const focusListeners = new Set<(session: SessionRef) => void>();

/** A mounted composer focuses its input when a file is added to its session. Returns the remover. */
export function onAddedToChat(listener: (session: SessionRef) => void): () => void {
  focusListeners.add(listener);
  return () => focusListeners.delete(listener);
}

/**
 * Adds the request's folder file to its session's draft. False when the host is unknown; a failed
 * read (an oversized file, a missing path, a disconnected host) shows as the draft's attachment error,
 * as folderDrop's accept does.
 */
export function addToChat(core: Core, request: AddToChatRequest): boolean {
  const { session, folder, path, selection } = request;
  const host = core.host(session.hostId);
  if (!host) return false;
  const draft = draftForAttachment(session.hostId, session.sessionId);
  for (const listener of [...focusListeners]) listener(session);
  if (!untracked(host.connected)) {
    draft.setAttachmentError(new Error("Host is not connected."));
    return true;
  }
  const used = untracked(draft.files).reduce((total, file) => total + file.size, 0);
  void host
    .attachFolderFile(folder, path, selection, used)
    .then((file) => draft.addFiles([file]))
    .catch((error: unknown) => draft.setAttachmentError(error));
  return true;
}

/** Handles `composer.add-file` until the remover runs (the newest handler wins). */
export function registerAddToChat(core: Core): () => void {
  return addToChatCommand.handle((request) => addToChat(core, request));
}
