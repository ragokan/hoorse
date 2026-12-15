// `access(X_OK)` is the native module's, and PATH is the one the login shell gave (Node's `process.env.PATH` once
// ensureLoginShellEnv ran).
import { join } from "path";

/** PATH's separator on the POSIX hosts the app runs on. NSH's path module has `delimiter` on its default export only: the named import is undefined. */
const PATH_DELIMITER = ":";

/**
 * A user-installed tool: `~/.local/bin` first, then PATH. A Finder-launched app's PATH is minimal
 * until the login shell environment arrives, and `~/.local/bin` is where UPDATE.md installs them.
 */
export async function resolveUserBinary(
  name: string,
  home: string,
  system: { path: string | undefined; isExecutable(file: string): Promise<boolean> },
): Promise<string | null> {
  const candidates = [
    join(home, ".local", "bin", name),
    ...(system.path ?? "")
      .split(PATH_DELIMITER)
      .filter(Boolean)
      .map((directory) => join(directory, name)),
  ];
  for (const candidate of candidates) {
    if (await system.isExecutable(candidate)) return candidate;
  }
  return null;
}
