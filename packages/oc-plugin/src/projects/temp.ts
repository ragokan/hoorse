import { realpath } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { withinRoot } from "../shared/path.js";

/** `/tmp` and `/var/folders` really live in `/private` on macOS; `/var/tmp` and the like elsewhere. */
const fixedRoots = ["/private", "/var", "/tmp"];
const temporaryNames = new Set(["tmp", ".tmp", "temp", ".temp"]);

/**
 * This host's temp roots: the fixed ones and `$TMPDIR`, each by its own path and its real path (`/tmp`
 * is `/private/tmp` on macOS). A root that holds the home folder is left out (a Fedora Silverblue
 * home is `/var/home/<user>`, and a `TMPDIR` of `/` is a mistake), so it cannot hide everything.
 */
export async function temporaryRoots({
  tmp = tmpdir(),
  home = homedir(),
}: { tmp?: string; home?: string } = {}): Promise<string[]> {
  const roots = new Set<string>();
  for (const root of [...fixedRoots, tmp]) {
    if (!path.isAbsolute(root)) continue;
    const lexical = path.resolve(root);
    roots.add(lexical);
    roots.add(await realpath(lexical).catch(() => lexical));
  }
  const homes = [home, await realpath(home).catch(() => home)];
  return [...roots].filter((root) => !homes.some((folder) => withinRoot(root, folder)));
}

/**
 * Whether a project's directory is throwaway: inside a temp root, or with a whole segment named
 * `tmp`, `.tmp`, `temp` or `.temp` (any case). Under the home folder only the segments below it
 * count, so a home or user named "temp" hides nothing. `~/tmpwork` and `~/templates` are not
 * temporary: a segment must match whole.
 */
export function isTemporaryPath(
  directory: unknown,
  roots: readonly string[],
  home = homedir(),
): boolean {
  if (typeof directory !== "string" || !path.isAbsolute(directory)) return false;
  const resolved = path.resolve(directory);
  if (roots.some((root) => withinRoot(root, resolved))) return true;
  const below = withinRoot(home, resolved) ? path.relative(home, resolved) : resolved;
  return below.split(path.sep).some((segment) => temporaryNames.has(segment.toLowerCase()));
}
