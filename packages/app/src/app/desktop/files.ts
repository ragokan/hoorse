// Reveal in Finder and Open in default app for files on this Mac: the desktop file bridge,
// with these checks:
// - Open in default app rechecks, on every call, that the host is the local daemon running now (a
//   host's serverId is only a claim). It resolves symlinks and requires a regular file with no execute
//   bits and an allow-listed text, code, config, document or media extension; anything else is
//   refused with a pointer to Reveal in Finder.
// - Reveal in Finder is gated to local hosts and does not recheck the daemon (as the source's
//   Finder and editor targets).
// Stricter than the source: NSH has no realpath and the app may only read the home folder, so the
// path is resolved component by component with lstat and readlink inside the home folder; a file,
// or a link to one, outside it is refused.
import { lstat, readlink } from "fs/promises";
import { homedir } from "os";
import { openPath as openNshPath } from "nsh/desktop";
import { run } from "process";
import { shellHosts } from "../hosts";

/** Extensions Open in default app accepts (default-app.ts documentExtensions). */
export const DEFAULT_APP_DOCUMENT_EXTENSIONS: ReadonlySet<string> = new Set([
  // Plain text, code and configuration. Omit file types with a stock launcher association.
  ".txt", ".text", ".md", ".markdown", ".rst", ".adoc", ".log", ".csv", ".tsv", ".json", ".jsonc", ".yaml",
  ".yml", ".toml", ".ini", ".conf", ".xml", ".css", ".js", ".ts", ".tsx", ".c", ".h", ".cpp", ".hpp", ".go",
  ".rs", ".java", ".kt", ".swift", ".sql", ".diff", ".patch",
  // Images, documents, audio and video.
  ".png", ".jpg", ".jpeg", ".gif", ".webp", ".heic", ".tif", ".tiff", ".bmp", ".avif", ".pdf", ".rtf", ".docx",
  ".xlsx", ".pptx", ".odt", ".ods", ".odp", ".pages", ".numbers", ".key", ".mp3", ".m4a", ".wav", ".flac", ".aac",
  ".aiff", ".mp4", ".mov", ".m4v", ".webm", ".mkv",
]);

const EXECUTE_BITS = 0o111;
/** Symlinks followed before giving up (the kernel's ELOOP limit). */
const MAX_LINKS = 40;

export const OTHER_HOST_MESSAGE = "This file is on another host";
export const NOT_OPENABLE_MESSAGE = "This file can't open in its default app. Use Reveal in Finder.";

/** Why the bridge refused or failed: `other-host`, `not-openable` (Reveal in Finder instead), `failed` (the system refused it). */
export class DesktopFileError extends Error {
  constructor(
    message: string,
    readonly code: "other-host" | "not-openable" | "failed",
  ) {
    super(message);
    this.name = "DesktopFileError";
  }
}

interface EntryStats {
  mode: number;
  isFile(): boolean;
  isSymbolicLink(): boolean;
}

/** What the bridge reaches the system through; tests replace it (`configureDesktopFileBridge`). */
export interface DesktopFileBridgeDeps {
  homeDir(): string;
  lstat(path: string): Promise<EntryStats>;
  readlink(path: string): Promise<string>;
  /** Runs `/usr/bin/open` with `args` (Reveal in Finder); rejects when it fails. */
  open(args: string[]): Promise<void>;
  /** Opens a local path in its default app (NSH's `openPath`); rejects when it fails. */
  openPath(path: string): Promise<void>;
  /** The host runs on this Mac (reactive; the UI gate). */
  isLocalHost(hostId: string): boolean;
  /** The host's connected daemon is the local daemon running now (rechecked per Open in default app). */
  confirmLocalHost(hostId: string): Promise<boolean>;
}

const systemDeps: DesktopFileBridgeDeps = {
  homeDir: () => homedir(),
  lstat: (path) => lstat(path),
  readlink: (path) => readlink(path),
  async open(args) {
    const out = await run("open", args, { timeoutMs: 15_000 });
    if (out.code !== 0) throw new DesktopFileError(out.stderr.trim() || `open exited with ${out.code}`, "failed");
  },
  async openPath(path) {
    try {
      await openNshPath(path);
    } catch (error) {
      throw new DesktopFileError(error instanceof Error ? error.message : String(error), "failed");
    }
  },
  isLocalHost: (hostId) => shellHosts().isLocalHost?.(hostId) ?? false,
  confirmLocalHost: (hostId) => shellHosts().confirmLocalHost?.(hostId) ?? Promise.resolve(false),
};

let deps: DesktopFileBridgeDeps = systemDeps;

/** Replaces some of the bridge's system access (tests); returns a function that restores it. */
export function configureDesktopFileBridge(overrides: Partial<DesktopFileBridgeDeps>): () => void {
  const previous = deps;
  deps = { ...deps, ...overrides };
  return () => {
    deps = previous;
  };
}

/** Whether Reveal in Finder and Open in default app apply to `hostId`'s files (reactive). */
export function isLocalHost(hostId: string): boolean {
  return deps.isLocalHost(hostId);
}

function parts(path: string): string[] {
  return path.split("/").filter((part) => part.length > 0);
}

function expandHome(path: string, home: string): string {
  if (path === "~") return home;
  if (path.startsWith("~/")) return `${home}/${path.slice(2)}`;
  return path;
}

function extensionOf(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot).toLowerCase() : "";
}

/**
 * `realpath` for paths in the home folder: follows every symlink along `path` (relative and
 * absolute, up to 40), applying `..` after the link it follows. Null when a component is missing,
 * the walk leaves the home folder, or the links loop.
 */
export async function resolveRealPathWithinHome(path: string): Promise<string | null> {
  const homeParts = parts(deps.homeDir());
  const home = `/${homeParts.join("/")}`;
  const within = (list: string[]) => list.length >= homeParts.length && homeParts.every((p, i) => list[i] === p);
  if (!path.startsWith("/")) return null;
  const requested = parts(path);
  if (!within(requested)) return null;
  let base = home;
  let rest = requested.slice(homeParts.length);
  let links = 0;
  while (rest.length > 0) {
    const part = rest.shift()!;
    if (part === ".") continue;
    if (part === "..") {
      if (base === home) return null;
      base = base.slice(0, base.lastIndexOf("/"));
      continue;
    }
    const next = `${base}/${part}`;
    const stats = await deps.lstat(next).catch(() => null);
    if (!stats) return null;
    if (!stats.isSymbolicLink()) {
      base = next;
      continue;
    }
    if (++links > MAX_LINKS) return null;
    const target = await deps.readlink(next).catch(() => null);
    if (!target) return null;
    if (target.startsWith("/")) {
      const targetParts = parts(target);
      if (!within(targetParts)) return null;
      base = home;
      rest = [...targetParts.slice(homeParts.length), ...rest];
    } else {
      rest = [...parts(target), ...rest];
    }
  }
  return base;
}

/**
 * The file Open in default app may hand to LaunchServices (resolveDefaultAppDocument): `path`
 * (absolute, `~` expanded) resolved through its symlinks to a regular file with no execute bits and
 * an allow-listed extension. Null otherwise.
 */
export async function resolveDefaultAppDocument(path: string): Promise<string | null> {
  const expanded = expandHome(path, deps.homeDir());
  if (!expanded.startsWith("/")) return null;
  const resolved = await resolveRealPathWithinHome(expanded);
  if (!resolved || !DEFAULT_APP_DOCUMENT_EXTENSIONS.has(extensionOf(resolved))) return null;
  const target = await deps.lstat(resolved).catch(() => null);
  if (!target?.isFile() || (target.mode & EXECUTE_BITS) !== 0) return null;
  return resolved;
}

export interface HostFile {
  /** The Core host id the path belongs to. */
  hostId: string;
  /** An absolute path on that host (`~/…` allowed). */
  path: string;
}

/**
 * Open in default app (NSH's shell open through `hoorse:editor:openInDefaultApp`). Rejects
 * with a `DesktopFileError`: `other-host` ("This file is on another host"), `not-openable` (refused:
 * "Use Reveal in Finder"), `failed`.
 */
export async function openPathInDefaultApp(file: HostFile): Promise<void> {
  if (!deps.isLocalHost(file.hostId) || !(await deps.confirmLocalHost(file.hostId))) {
    throw new DesktopFileError(OTHER_HOST_MESSAGE, "other-host");
  }
  const document = await resolveDefaultAppDocument(file.path);
  if (!document) throw new DesktopFileError(NOT_OPENABLE_MESSAGE, "not-openable");
  await deps.openPath(document);
}

/**
 * Reveal in Finder (shell.showItemInFolder, `open -R`): the file or folder selected in a Finder
 * window. Local hosts only (`other-host` otherwise); no daemon recheck, as in the source.
 */
export async function revealPathInFinder(file: HostFile): Promise<void> {
  if (!deps.isLocalHost(file.hostId)) throw new DesktopFileError(OTHER_HOST_MESSAGE, "other-host");
  const path = expandHome(file.path, deps.homeDir());
  if (!path.startsWith("/")) throw new DesktopFileError("Can't reveal a relative path.", "failed");
  await deps.open(["-R", path]);
}