import { Clipboard } from "nsh";
import { showHiddenCharacters } from "@hoorse/protocol/hidden-characters";
import type { FoundEntry, HostStore } from "../../../core";
import { confirmDialog, toast } from "../../../ui";
import type { SidePanelScope } from "../../../app";
import { escapeExplorerPath } from "../logic/paths";
import { dropExplorerEntry } from "./explorer";

export type { FoundEntry };

/** Writes `text` to the clipboard; rejects when the system refuses it. */
export async function copyText(text: string): Promise<void> {
  const result = await Clipboard.writeText(text);
  if (result === "failed") throw new Error("The clipboard refused the text.");
}

/**
 * Files' Delete: asks first (the name, and for a folder everything in it), then deletes through
 * `host.files.delete`. On success the tree drops the row and a toast confirms; a refusal shows the
 * daemon's message. The dialog says the deletion cannot be undone: the daemon removes it for good.
 */
export async function deleteExplorerEntry(input: {
  scope: SidePanelScope;
  host: HostStore;
  /** Folder-relative path (not the root). */
  path: string;
  kind: "file" | "directory";
}): Promise<boolean> {
  const name = showHiddenCharacters(input.path.split("/").filter(Boolean).pop() ?? input.path);
  const confirmed = await confirmDialog({
    title:
      input.kind === "directory"
        ? `Delete the folder ${name} and everything in it?`
        : `Delete ${name}?`,
    message: "This can't be undone.",
    confirmLabel: "Delete",
    cancelLabel: "Cancel",
    destructive: true,
  });
  if (!confirmed) return false;
  try {
    await input.host.files.delete(input.scope.folder.trim(), escapeExplorerPath(input.path));
  } catch (error) {
    toast.error(error instanceof Error && error.message ? error.message : "Could not delete the item");
    return false;
  }
  dropExplorerEntry(input.scope, input.path);
  toast.show(`Deleted ${name}`, { variant: "success" });
  return true;
}

/**
 * Files filter search (DaemonClient.getDirectorySuggestions with includeFiles and
 * includeDirectories, through core `files.find`). A failed search propagates: the daemon
 * always offers it, so there is no folder walk to fall back to.
 */
export async function findEntries(
  host: HostStore,
  folder: string,
  query: string,
  options: { limit: number; includeDirectories: boolean },
): Promise<FoundEntry[]> {
  return host.files.find(folder, query, { limit: options.limit, includeFiles: true, includeDirectories: options.includeDirectories });
}
