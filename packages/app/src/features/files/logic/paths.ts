
export function isAbsolutePath(value: string): boolean {
  return value.startsWith("/") || /^[A-Za-z]:[\\/]/.test(value) || value.startsWith("\\\\");
}

export function buildAbsoluteExplorerPath(input: { folderRoot: string; entryPath: string }): string {
  const entry = unescapeExplorerPath(input.entryPath);
  if (!input.folderRoot || isAbsolutePath(entry)) return entry;
  const prefix = input.folderRoot.replace(/[\\/]+$/, "");
  // A filesystem root keeps its one separator: trimming `/` would leave a relative path.
  const directory = isAbsolutePath(input.folderRoot) && !isAbsolutePath(prefix) ? input.folderRoot.slice(0, prefix.length + 1) : prefix;
  const segments = entry.split(/[\\/]+/).filter(Boolean);
  if (segments.length === 0 || entry === ".") return directory;
  const separator = directory.includes("\\") ? "\\" : "/";
  return [prefix, ...segments].join(separator);
}

export function hasHomePathPrefix(path: string): boolean {
  return path === "~" || path.startsWith("~/");
}

/** The file service and older link tabs reserve a leading tilde for the host home. */
export function escapeExplorerPath(path: string): string {
  return hasHomePathPrefix(path) ? `./${path}` : path;
}

export function unescapeExplorerPath(path: string): string {
  return path.startsWith("./") && hasHomePathPrefix(path.slice(2)) ? path.slice(2) : path;
}

export function folderRelativeActionPath(path: string, root: string): string | null {
  const prefix = root.endsWith("/") ? root : `${root}/`;
  const relative = unescapeExplorerPath(path.startsWith(prefix) ? path.slice(prefix.length) : path);
  if (!relative || relative === ".") return null;
  if (isAbsolutePath(relative) || relative.split("/").some((part) => part === "..")) return null;
  return relative;
}

export function resolveExplorerActionPaths(input: {
  path: string;
  root: string;
  fallbackRoot?: string;
  pathOrigin?: "folder" | "link";
}): { absolute: string; relative: string | null } {
  const { path, root, fallbackRoot, pathOrigin } = input;
  if (pathOrigin === "link" && hasHomePathPrefix(path)) return { absolute: path, relative: null };
  const relative =
    folderRelativeActionPath(path, root) ?? (fallbackRoot ? folderRelativeActionPath(path, fallbackRoot) : null);
  return {
    absolute: isAbsolutePath(path) ? path : `${root.replace(/\/$/, "")}/${relative ?? path}`,
    relative,
  };
}

/**
 * A listing's path as the explorer keys it: relative to the folder, `.` for the root. The daemon
 * answers with folder-relative paths; the fixture transport answers with absolute ones.
 */
export function toExplorerPath(path: string, folderRoot: string): string {
  const root = folderRoot.replace(/\/+$/, "");
  if (path === root || path === "" || path === ".") return ".";
  if (path.startsWith(`${root}/`)) return path.slice(root.length + 1);
  return path.replace(/^\.\//, "");
}

export interface FilePreviewReadTarget {
  cwd: string;
  path: string;
}

function trimTrailingSeparators(value: string): string {
  if (value === "/" || /^[A-Za-z]:[\\/]?$/.test(value)) return value.replace(/\\/g, "/");
  return value.replace(/[\\/]+$/, "");
}

function normalizeForPathComparison(value: string): string {
  const normalized = trimTrailingSeparators(value.replace(/\\/g, "/"));
  if (/^[A-Za-z]:\//.test(normalized)) return `${normalized.slice(0, 1).toUpperCase()}${normalized.slice(1)}`;
  return normalized;
}

function isPathWithinRoot(candidatePath: string, rootPath: string): boolean {
  const candidate = normalizeForPathComparison(candidatePath);
  const root = normalizeForPathComparison(rootPath);
  if (!candidate || !root) return false;
  if (root === "/") return candidate.startsWith("/");
  if (candidate === root) return true;
  return candidate.startsWith(`${root}/`);
}

function deriveFilesystemRootFromAbsolutePath(value: string): string | null {
  if (value.startsWith("/")) return "/";
  const driveMatch = /^([A-Za-z]:)[\\/]/.exec(value);
  if (driveMatch?.[1]) return `${driveMatch[1]}/`;
  const uncMatch = /^(\\\\[^\\]+\\[^\\]+)/.exec(value);
  if (uncMatch?.[1]) return uncMatch[1];
  return null;
}

function isHomeRelativePath(value: string): boolean {
  return value === "~" || value.startsWith("~/") || value.startsWith("~\\");
}

export function resolveFilePreviewReadTarget(input: { path: string; folderRoot?: string }): FilePreviewReadTarget | null {
  const previewPath = input.path.trim();
  if (!previewPath) return null;
  if (isHomeRelativePath(previewPath)) return { cwd: "~", path: previewPath };
  const folderRoot = input.folderRoot?.trim();
  if (!isAbsolutePath(previewPath)) {
    if (!folderRoot || !isAbsolutePath(folderRoot)) return null;
    return { cwd: folderRoot, path: previewPath };
  }
  if (folderRoot && isAbsolutePath(folderRoot) && isPathWithinRoot(previewPath, folderRoot)) {
    return { cwd: folderRoot, path: previewPath };
  }
  const filesystemRoot = deriveFilesystemRootFromAbsolutePath(previewPath);
  if (!filesystemRoot) return null;
  return { cwd: filesystemRoot, path: previewPath };
}
