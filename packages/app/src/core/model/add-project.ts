// The Add project flow's data rules: which methods a host offers, how a typed query searches the
// host's folders, how project paths and the daemon's matches merge into the picker's rows, and how
// a new directory is named. Add project has no Clone. The page stack (add-project-flow/model.ts) is UI
// state and stays with the feature.
import { scorePathMatch } from "@hoorse/protocol/search/text-match";

/** Add project's methods. There is no Clone. */
export type AddProjectMethodId = "directory-search" | "browse" | "new-directory";

export interface AddProjectHost {
  hostId: string;
  label: string;
  /** Browse opens the system's folder dialog: only for this machine's daemon, where there is one. */
  canBrowse: boolean;
}

export interface AddProjectMethodOption {
  id: AddProjectMethodId;
  label: string;
  description: string;
}

/** A picker row: a typed path to open as is, or a suggestion (a project path or a daemon match). */
export type ProjectPickerOption = { kind: "path"; path: string } | { kind: "suggestion"; path: string };

export function filterAddProjectHosts<T extends AddProjectHost>(hosts: readonly T[], query: string): T[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return [...hosts];
  return hosts.filter(
    (host) => host.label.toLowerCase().includes(normalized) || host.hostId.toLowerCase().includes(normalized),
  );
}

export function buildAddProjectMethods(host: Pick<AddProjectHost, "label" | "canBrowse">): AddProjectMethodOption[] {
  const options: AddProjectMethodOption[] = [];
  options.push({
    id: "directory-search",
    label: "Search for directory",
    description: `Find a directory on ${host.label}`,
  });
  if (host.canBrowse) {
    options.push({
      id: "browse",
      label: "Browse",
      description: "Choose or create a directory in Finder",
    });
  }
  options.push({
    id: "new-directory",
    label: "New directory",
    description: `Create an empty directory on ${host.label}`,
  });
  return options;
}

/** Shortens a host path by replacing its macOS home folder prefix (/Users/<name>) with ~. */
export function shortenPath(path: string | undefined | null): string {
  if (!path) return "";
  return path.replace(/^\/Users\/[^/]+/, "~");
}

function parentDirectory(path: string): string | null {
  const trimmed = path.replace(/[\\/]+$/, "");
  const index = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  if (index < 0) return null;
  if (index === 0) return trimmed.slice(0, 1);
  return trimmed.slice(0, index);
}

/**
 * How a row names a directory: its own name, with the folder that holds it as context (so
 * `acme-web` and `acme-api` under one long path stay apart when a narrow row cuts the path).
 */
export function describeDirectory(path: string): { name: string; parent: string | null } {
  const shown = shortenPath(path);
  const trimmed = shown.replace(/[\\/]+$/, "");
  const parent = parentDirectory(shown);
  if (parent === null) return { name: trimmed || shown, parent: null };
  return { name: trimmed.slice(parent.length).replace(/^[\\/]+/, ""), parent };
}

export function joinDirectoryPath(parent: string, name: string): string {
  const trimmedParent = parent.replace(/[\\/]+$/, "");
  const separator = trimmedParent.includes("\\") && !trimmedParent.includes("/") ? "\\" : "/";
  return `${trimmedParent}${separator}${name}`;
}

/** The New directory name check: what the flow says before it asks the host. Null when fine. */
export function directoryNameError(name: string): string | null {
  const trimmed = name.trim();
  return !trimmed || trimmed === "." || trimmed === ".." || /[\\/]/.test(trimmed) ? "Enter a directory name" : null;
}

export function isAbsoluteFolder(folder: string) {
  return folder.startsWith("/") || /^[A-Za-z]:[\\/]/.test(folder);
}

/**
 * How a typed query searches the host (new-session/folders.ts): an absolute path searches its
 * parent folder for the last segment, and `resolve` turns the daemon's relative matches back into
 * absolute paths; anything else searches the home folder by name.
 */
export function folderSearch(query: string): { input: { query: string; cwd?: string }; resolve(directory: string): string } {
  if (!isAbsoluteFolder(query)) return { input: { query }, resolve: (directory) => directory };
  const separator = Math.max(query.lastIndexOf("/"), query.lastIndexOf("\\"));
  const cwd = query.slice(0, separator + 1);
  return {
    input: { cwd, query: query.slice(separator + 1) },
    resolve: (directory) => cwd + directory.replace(/^\.\//, ""),
  };
}

/** Project paths follow the daemon's POSIX filesystem semantics. */
export function isOpenableProjectPath(query: string): boolean {
  const trimmed = query.trim();
  return trimmed.startsWith("/") || trimmed.startsWith("~");
}

function uniquePaths(paths: readonly string[]): string[] {
  const seen = new Set<string>();
  const ordered: string[] = [];
  for (const path of paths) {
    const trimmed = path.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    ordered.push(trimmed);
  }
  return ordered;
}

function normalizePath(value: string): string {
  return value.trim().replace(/\\/g, "/").toLowerCase();
}

/**
 * The project paths that match `query` (the shared path matcher, in their own order), then the
 * daemon's matches (already ranked). No query: the project paths alone.
 */
export function buildWorkingDirectorySuggestions(input: {
  recommendedPaths: readonly string[];
  serverPaths: readonly string[];
  query: string;
}): string[] {
  const query = input.query.trim();
  const recommended = uniquePaths(input.recommendedPaths);
  if (!query) return recommended;
  const normalizedQuery = normalizePath(query);
  const matching = recommended.filter(
    (path) => ["~", "~/"].includes(normalizedQuery) || scorePathMatch(normalizedQuery, normalizePath(path)) !== null,
  );
  return uniquePaths([...matching, ...input.serverPaths]);
}

/** The picker's rows: a typed absolute or ~ path first (when it is not a suggestion already), then suggestions. */
/**
 * The folder a typed path names, as the host takes it. OpenCode keys a folder by its exact
 * path, so the daemon refuses a spelling with a trailing slash rather than open a second copy of the
 * folder; the typed `/repo/app/` opens `/repo/app`.
 */
export function typedFolderPath(query: string): string {
  return query.length > 1 ? query.replace(/\/+$/, "") || "/" : query;
}

/**
 * A typed path with `~` expanded against the HOST's home folder (the daemon refuses a `~`
 * spelling outright, and the home is the host's, never this device's). Without a known home
 * the typed path stands as it is, and the daemon's refusal surfaces as before.
 */
export function expandHomePath(path: string, homeDir: string | undefined): string {
  const typed = typedFolderPath(path.trim());
  if (!homeDir || !(typed === "~" || typed.startsWith("~/"))) return typed;
  return typed === "~" ? homeDir : `${homeDir}${typed.slice(1)}`;
}

/**
 * The host's home folder, read off a `~` search (`suggestDirectories("~")`): with no folder to
 * search, the daemon lists its home folder's own children as absolute `<home>/<name>` paths, so
 * the rows' shared parent is the home. A blank query lists nothing (the daemon browses the home
 * folder only through an explicit `~`), and rows that do not agree on one parent make no claim:
 * a wrong guess would rewrite a typed path into a folder the user never named.
 */
export function homeFromTildeSearch(paths: readonly string[]): string | undefined {
  const parents = new Set(paths.map((path) => (isAbsoluteFolder(path) ? parentDirectory(path) : null)));
  const [home] = parents;
  return parents.size === 1 && home ? home : undefined;
}

export function buildProjectPickerOptions(input: {
  recommendedPaths: readonly string[];
  serverPaths: readonly string[];
  query: string;
  /** The host's home folder, to expand a typed `~` path against (see expandHomePath). */
  homeDir?: string;
}): ProjectPickerOption[] {
  const suggestedPaths = buildWorkingDirectorySuggestions(input);
  const suggestions = suggestedPaths.map<ProjectPickerOption>((path) => ({ kind: "suggestion", path }));
  const trimmed = input.query.trim();
  const typedPath = expandHomePath(trimmed, input.homeDir);
  if (!isOpenableProjectPath(trimmed) || suggestedPaths.includes(typedPath)) return suggestions;
  return [{ kind: "path", path: typedPath }, ...suggestions];
}