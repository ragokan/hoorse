import type { SessionInfo } from "@opencode/client";
import type { OwnServiceClient } from "../runtime/own-service.js";
import { stat } from "node:fs/promises";
import { ArchiveError } from "./archive-error.js";

/** The original folder must still exist; unarchive never creates or restores it. */
export async function unarchiveSession(
  client: OwnServiceClient,
  session: SessionInfo,
  signal?: AbortSignal,
) {
  const { directory } = session.location;
  const entry = await stat(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT" || error.code === "ENOTDIR" || error.code === "ELOOP")
      return undefined;
    throw error;
  });
  if (!entry?.isDirectory())
    throw new ArchiveError(
      "folder_unavailable",
      "The session folder is unavailable: " + directory + ". Restore it, then retry Unarchive.",
    );
  await client.session.update({ sessionID: session.id, archived: false }, { signal });
}
