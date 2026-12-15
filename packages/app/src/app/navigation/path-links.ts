// Paths in the timeline (inline paths, tool-call files, Markdown links) open as follows:
//   - a file: a file tab in the session folder's side panel, at its lines;
//   - a folder inside the session's folder: revealed and expanded in the Files tab;
//   - a folder outside it (absolute, or under ~): the host's folder route (buildHostFolderRoute).
// A path with no trailing slash is listed on the host first: a dotted name can be either.
import { revealInFilesTab, folderRelativePath } from "../feature-commands";
import { shellHosts } from "../hosts";
import { openInSidePanel } from "../panels/side-panel-store";
import { navigate } from "./router";

export interface PathLink {
  hostId: string;
  /** The session's folder (the side panel's scope); null when it has none. */
  folder: string | null;
  /** The session whose panel a file opens in; null: the folder screen's panel. */
  sessionId?: string | null;
  /** As written: relative to the folder, absolute, or under `~`; a trailing `/` names a folder. */
  path: string;
  /** 1-based lines; a link with a line is a file. */
  lineStart?: number;
  lineEnd?: number;
}

export type PathLinkDestination =
  /** `path`: folder-relative when `inFolder`, else absolute (or under `~`). */
  | { kind: "file"; path: string; inFolder: boolean; lineStart?: number; lineEnd?: number }
  /** A folder inside the session's folder, folder-relative (`""` is the folder itself). */
  | { kind: "directory"; path: string }
  /** A folder outside the session's folder: absolute, or under `~`. */
  | { kind: "outside-directory"; path: string };

const isHomePath = (path: string): boolean => path === "~" || path.startsWith("~/");
const isAbsolutePath = (path: string): boolean => path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(path);

/** Collapses `.`, `..` and repeated slashes, keeping the leading `/` or `~`. */
function normalizeOutside(path: string): string {
  // A Windows drive path goes to the host as written.
  if (/^[A-Za-z]:[\\/]/.test(path)) return path;
  const home = isHomePath(path);
  const parts: string[] = [];
  for (const part of (home ? path.slice(1) : path).split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  const joined = parts.join("/");
  if (home) return joined ? `~/${joined}` : "~";
  return `/${joined}`;
}

async function isDirectory(hostId: string, folder: string, path: string): Promise<boolean> {
  const probe = shellHosts().isDirectory;
  if (!probe) return false;
  try {
    return await probe(hostId, folder, path);
  } catch {
    return false;
  }
}

/** Where a path link goes, asking the host whether a path without a trailing slash is a folder. */
export async function resolvePathLink(link: PathLink): Promise<PathLinkDestination | null> {
  const raw = link.path.trim().replace(/^file:\/\//, "");
  if (!raw) return null;
  const named = raw.length > 1 && raw.endsWith("/");
  const lines = link.lineStart === undefined ? {} : { lineStart: link.lineStart, ...(link.lineEnd === undefined ? {} : { lineEnd: link.lineEnd }) };
  const folder = link.folder ? link.folder.replace(/\/+$/, "") || "/" : null;
  const inside = folder && !isHomePath(raw) ? folderRelativePath(folder, raw) : null;
  if (folder && inside !== null) {
    if (inside === "" || named) return { kind: "directory", path: inside };
    if (link.lineStart === undefined && (await isDirectory(link.hostId, folder, inside))) return { kind: "directory", path: inside };
    return { kind: "file", path: inside, inFolder: true, ...lines };
  }
  const outside = isHomePath(raw) || isAbsolutePath(raw) ? normalizeOutside(raw) : folder ? normalizeOutside(`${folder}/${raw}`) : null;
  if (!outside) return null;
  if (named || outside === "~") return { kind: "outside-directory", path: outside };
  if (link.lineStart === undefined && !isHomePath(outside) && (await isDirectory(link.hostId, folder ?? "/", outside))) {
    return { kind: "outside-directory", path: outside };
  }
  return { kind: "file", path: outside, inFolder: false, ...lines };
}

let generation = 0;

/**
 * Opens a path link (see the top of this file) and returns where it went, or null when it went
 * nowhere: an empty path, a file or a folder of a session without a folder (no side panel), or a
 * newer `openPathLink` / `cancelPathLinks` while the host was asked.
 */
export async function openPathLink(link: PathLink): Promise<PathLinkDestination | null> {
  const own = ++generation;
  const destination = await resolvePathLink(link);
  if (!destination || own !== generation) return null;
  const scope = link.folder ? { hostId: link.hostId, folder: link.folder, sessionId: link.sessionId ?? null } : null;
  switch (destination.kind) {
    case "file": {
      if (!scope) return null;
      // The file service reserves a leading ~ for the host home (explorer-paths.ts escapeExplorerPath).
      const path = destination.inFolder && isHomePath(destination.path) ? `./${destination.path}` : destination.path;
      const { kind: _kind, inFolder: _inFolder, ...lines } = destination;
      openInSidePanel({ scope, target: { kind: "file", ...lines, path } });
      return destination;
    }
    case "directory":
      if (!scope) return null;
      revealInFilesTab(scope, destination.path, { expand: true });
      return destination;
    case "outside-directory":
      navigate({ kind: "folder", hostId: link.hostId, folder: destination.path });
      return destination;
  }
}

/** Drops a pending `openPathLink` (the screen went inactive). */
export function cancelPathLinks(): void {
  generation++;
}