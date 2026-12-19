import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

/** The control folder: the one folder whose Location may change host-wide plugin state. */
export function controlFolder() {
  return join(
    process.env.XDG_DATA_HOME ?? join(homedir(), ".local/share"),
    "opencode-improved/control",
  );
}

/** The control folder's real path, or undefined while it does not exist. */
export async function controlFolderReal(folder = controlFolder()) {
  try {
    return await realpath(folder);
  } catch (error) {
    // Shared modules import no package, so not cc-proxy's isEnoent.
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    return undefined;
  }
}
