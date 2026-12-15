import { Clipboard } from "nsh";
import type { FoundEntry, HostStore } from "../../../core";

export type { FoundEntry };

/** Writes `text` to the clipboard; rejects when the system refuses it. */
export async function copyText(text: string): Promise<void> {
  const result = await Clipboard.writeText(text);
  if (result === "failed") throw new Error("The clipboard refused the text.");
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
