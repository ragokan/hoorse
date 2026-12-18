// What an agent may touch from its own computer (docs/trustme.md#agent-computers). Pure checks, no process or model
// call, so the shell hook, the tool hook and the tests share them.
import { lstatSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";

const AGENT_ID = /^[a-z0-9-]{1,48}$/;

/** The real path of `path`, or undefined when it doesn't exist or can't be read. */
function real(path: string): string | undefined {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
}

/** Whether `child` is `parent` or inside it, both real paths. */
export function within(parent: string, child: string): boolean {
  const rest = relative(parent, child);
  return rest === "" || (!rest.startsWith("..") && !isAbsolute(rest));
}

export interface AgentFolder {
  /** The agent id: the folder's name. */
  readonly id: string;
  /** The folder's real path, which is also where the agent's computer sees it. */
  readonly folder: string;
}

/**
 * The agent whose folder `directory` is: a direct child of the agents folder named by an agent id. Anything else (the
 * instance's own scratch folders, a test's project) is no agent's, and gets no computer.
 */
export function agentFolderOf(directory: string, agentsDir: string): AgentFolder | undefined {
  const folder = real(directory);
  const agents = real(agentsDir);
  if (!folder || !agents || dirname(folder) !== agents) return undefined;
  const id = basename(folder);
  return AGENT_ID.test(id) ? { id, folder } : undefined;
}

/**
 * Whether `path` (absolute, or relative to `base`) stays inside `folder` (a real path) once every link on the way is
 * followed. A path that doesn't exist yet is judged by its nearest existing parent, and may not climb out with "..".
 */
export function staysInside(path: string, folder: string, base: string = folder): boolean {
  const target = resolve(base, path);
  const missing: string[] = [];
  let existing = target;
  while (real(existing) === undefined) {
    const parent = dirname(existing);
    if (parent === existing) return false;
    missing.unshift(basename(existing));
    existing = parent;
  }
  if (missing.includes("..")) return false;
  const resolved = real(existing)!;
  // A dangling link on the way would be created through: refuse a missing name whose parent is a link.
  try {
    if (missing.length > 0 && lstatSync(join(existing, missing[0]!)).isSymbolicLink()) return false;
  } catch {
    // Absent, as expected.
  }
  return within(folder, join(resolved, ...missing));
}

/** The files an apply_patch text adds, changes, deletes or moves to. */
export function patchPaths(patch: string): string[] {
  const paths: string[] = [];
  for (const line of patch.split("\n")) {
    const match = /^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/.exec(
      line.trimEnd(),
    );
    if (match) paths.push(match[1]!.trim());
  }
  return paths;
}

/** The smolvm machine of an agent. */
export const machineName = (agentId: string) => `tm-${agentId}`;

/**
 * The folders of an agent's folder that its computer may write: everything else in the folder (AGENTS.md, CLAUDE.md,
 * memory/, .claude/, opencode.json and any name the host reads as configuration) reaches the computer read-only, so
 * nothing run there can change what the host loads into a chat. The host enforces it: smolvm hands libkrun a
 * read-only virtiofs share, which a remount in the computer can't lift.
 */
export const WRITABLE_FOLDERS = ["files", "images"] as const;
