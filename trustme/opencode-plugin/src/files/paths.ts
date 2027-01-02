// What in an agent's folder only Trustme writes, and how a path a tool is given is held to the folder (files tools and the
// computers' rules, docs/trustme.md#files).
import { isAbsolute, relative } from "node:path";

// Controls are single UTF-16 units, so scanning units finds them all.
const unsafeName = (part: string) =>
  part.split("").some((unit) => unit.charCodeAt(0) < 32 || unit === "\\");
// In lower case: the Mac's file system takes "Memory" and "agents.md" for the same files.
const PROTECTED_NAMES = new Set([
  "claude.md",
  "claude.local.md",
  "agents.md",
  ".mcp.json",
  "opencode.json",
  "opencode.jsonc",
]);
// A Git or Mercurial config can name a command the host runs.
const PROTECTED_FOLDERS = new Set([
  ".claude",
  ".opencode",
  ".agents",
  ".git",
  ".hg",
  "memory",
  "run",
]);

/** A name as a case-insensitive file system compares it: up first, since "ſ" and "K" (Kelvin) only fold that way. */
const folded = (name: string) => name.toUpperCase().toLowerCase();

/** Whether a path in the agent folder (its parts) is one only Trustme writes: instructions, settings, memory. */
export function protectedPath(parts: readonly string[]): boolean {
  if (parts.length === 0) return true;
  if (PROTECTED_FOLDERS.has(folded(parts[0]))) return true;
  return PROTECTED_NAMES.has(folded(parts[parts.length - 1]));
}

/** The parts of a path in the folder, absolute or relative; throws for one that leaves it. */
export function folderParts(folder: string, input: string): string[] {
  const outside = () => new Error("outside the folder");
  let path = input;
  if (isAbsolute(path)) {
    const rel = relative(folder, path);
    if (!rel || rel.startsWith("..") || isAbsolute(rel)) throw outside();
    path = rel;
  }
  path = path.replace(/^(\.\/)+/, "");
  const parts = path.split("/");
  if (
    !path ||
    path.startsWith("~") ||
    parts.some((part) => !part || part === "." || part === ".." || unsafeName(part))
  )
    throw outside();
  return parts;
}
