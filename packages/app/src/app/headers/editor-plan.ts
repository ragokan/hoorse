// What the header's Open in Zed button and a folder row's "Open in Zed" ask the desktop to open,
// and resolveFolderFilePaths (POSIX paths only).
import type { HostRoute } from "../../core";
import { type DesktopEditorId, hasDesktopOpenBridge, openDesktopTarget, type OpenDesktopTargetInput } from "../desktop/editors";
import { shellHosts } from "../hosts";
import { toast } from "../../ui";

// ── resolveFolderFilePaths ──────────────────────────────────────────────────────────────────────

export interface FolderFileLocation {
  path: string;
  lineStart?: number;
}

export interface ResolvedFolderFilePaths {
  absolutePath: string;
  /** The path inside the folder; null for a file outside it. */
  relativePath: string | null;
}

function normalizeSegments(value: string, rejectEscape: boolean): string | null {
  const segments: string[] = [];
  for (const segment of value.split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      if (segments.length === 0) {
        if (rejectEscape) return null;
        continue;
      }
      segments.pop();
      continue;
    }
    segments.push(segment);
  }
  return segments.join("/");
}

function normalizeAbsolute(value: string): string | null {
  if (!value.startsWith("/")) return null;
  const prefix = value.startsWith("//") ? "//" : "/";
  const body = normalizeSegments(value.replace(/^\/+/, ""), false) ?? "";
  const joined = `${prefix}${body}`;
  return joined.length > 1 ? joined.replace(/\/+$/, "") || "/" : joined;
}

/** A file's absolute path and its path in the folder (null outside it); null for the folder itself. */
export function resolveFolderFilePaths(input: { path: string; folderRoot: string }): ResolvedFolderFilePaths | null {
  const filePath = input.path.trim();
  const root = normalizeAbsolute(input.folderRoot.trim());
  if (!filePath || !root) return null;
  const within = root.endsWith("/") ? root : `${root}/`;
  if (filePath.startsWith("/")) {
    const file = normalizeAbsolute(filePath);
    if (!file || file === root) return null;
    return { absolutePath: file, relativePath: file.startsWith(within) ? file.slice(within.length) : null };
  }
  if (filePath === "~" || filePath.startsWith("~/")) return null;
  const relativePath = normalizeSegments(filePath.replace(/^\/+/, ""), true);
  if (!relativePath) return null;
  return { absolutePath: `${within}${relativePath}`, relativePath };
}

// ── Planner ─────────────────────────────────────────────────────────────────────────────────────

export interface PlanEditorOpenInput {
  editorId: DesktopEditorId;
  folderDirectory: string;
  /** A directory inside the folder to open instead of the folder itself. */
  directoryPath?: string | null;
  activeFile?: FolderFileLocation | null;
  resolvedActiveFile?: ResolvedFolderFilePaths | null;
  isLocalExecution: boolean;
  /** A remote host's SSH address: its paths open in an editor over SSH. */
  sshHost?: string | null;
}

function resolveActiveFile(input: Pick<PlanEditorOpenInput, "activeFile" | "resolvedActiveFile" | "folderDirectory">): ResolvedFolderFilePaths | null {
  if (input.resolvedActiveFile !== undefined) return input.resolvedActiveFile;
  return input.activeFile ? resolveFolderFilePaths({ path: input.activeFile.path, folderRoot: input.folderDirectory }) : null;
}

/**
 * What to ask the desktop to open: this Mac's own paths directly, another host's over SSH. Nothing
 * for a host with no SSH address, whose paths would name whatever sits at them on this Mac.
 */
export function planEditorOpen(input: PlanEditorOpenInput): OpenDesktopTargetInput | null {
  const sshHost = input.isLocalExecution ? null : input.sshHost;
  if (!input.isLocalExecution && !sshHost) return null;
  const hasDirectory = input.directoryPath !== undefined && input.directoryPath !== null;
  const resolvedDirectory = hasDirectory ? resolveFolderFilePaths({ path: input.directoryPath!, folderRoot: input.folderDirectory }) : null;
  if (hasDirectory && !resolvedDirectory?.relativePath) return null;
  const workspacePath = resolvedDirectory?.absolutePath ?? input.folderDirectory;
  const remote = sshHost ? { sshHost } : {};
  const resolvedFile = resolveActiveFile(input);
  if (!resolvedFile) return { editorId: input.editorId, workspacePath, ...remote };
  return {
    editorId: input.editorId,
    workspacePath,
    filePath: resolvedFile.absolutePath,
    ...(input.activeFile?.lineStart ? { line: input.activeFile.lineStart } : {}),
    ...remote,
  };
}

// ── SSH host ────────────────────────────────────────────────────────────────────────────────────

// A hostname or IPv4 address, as the URL parser lowercases it. IPv6 keeps its brackets and fails.
const SSH_HOST = /^[a-z0-9][a-z0-9.-]{0,252}$/;
const LOOPBACK = /^(localhost|127\.\d+\.\d+\.\d+)$/;

function routeHostname(route: HostRoute): string | null {
  if (route.type !== "directTcp") return null;
  try {
    return new URL(`http://${route.endpoint}`).hostname;
  } catch {
    return null;
  }
}

/**
 * The address an editor reaches a host over SSH by: the hostname of its first saved address that
 * isn't this Mac, in dial order. `~/.ssh/config` maps it to a user, key, port or proxy.
 */
export function sshHostForRoutes(routes: readonly HostRoute[]): string | null {
  for (const route of routes) {
    const hostname = routeHostname(route);
    if (hostname && !LOOPBACK.test(hostname) && SSH_HOST.test(hostname)) return hostname;
  }
  return null;
}

/**
 * How the desktop app opens a host's paths (reactive): here for this Mac's own host, over SSH for
 * another saved host with an SSH address, and not at all elsewhere.
 */
export function editorOpenHost(hostId: string): { isLocal: boolean; sshHost: string | null } {
  const hosts = shellHosts();
  if (!hasDesktopOpenBridge()) return { isLocal: false, sshHost: null };
  if (hosts.isLocalHost?.(hostId)) return { isLocal: true, sshHost: null };
  return { isLocal: false, sshHost: hosts.sshHost?.(hostId) ?? null };
}

// ── Open in editor ──────────────────────────────────────────────────────────────────────────────

/**
 * Opens a folder inside the folder `scope` names in Zed: here for this Mac's own host,
 * over SSH for another saved host. Null for a window that isn't the desktop app, or a host with no
 * SSH address (reactive).
 */
export function directoryEditorOpener(scope: { hostId: string; folder: string }): ((directoryPath: string) => void) | null {
  const { isLocal, sshHost } = editorOpenHost(scope.hostId);
  if (!isLocal && !sshHost) return null;
  return (directoryPath) => {
    const input = planEditorOpen({ editorId: "zed", folderDirectory: scope.folder, directoryPath, isLocalExecution: isLocal, sshHost });
    if (!input) return;
    openDesktopTarget(input).catch((cause: unknown) => {
      toast.error(cause instanceof Error && cause.message ? cause.message : "Couldn't open folder");
    });
  };
}