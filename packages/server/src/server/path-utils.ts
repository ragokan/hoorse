import { homedir } from "node:os";
import { isAbsolute, resolve } from "node:path";

function hasHomePrefix(value: string): boolean {
  return value === "~" || value.startsWith("~/");
}

/** Spaces belong to the name: trimming `notes.txt ` names its sibling. Trim a path the user typed where it is read. */
export function expandUserPath(value: string): string {
  if (hasHomePrefix(value)) {
    return resolve(homedir(), value.slice(2));
  }
  return resolve(value);
}

export function resolvePathFromBase(baseCwd: string, requestedPath: string): string {
  if (hasHomePrefix(requestedPath) || isAbsolute(requestedPath)) {
    return expandUserPath(requestedPath);
  }
  return resolve(baseCwd, requestedPath);
}
