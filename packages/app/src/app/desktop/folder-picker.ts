// A native folder picker on this Mac: NSH's `FileDialog.openFolder` (nsh.json `"picker": true`), the system's
// open panel as a sheet of the app's window, with New Folder. It picks on the machine the app runs on, so
// offer it for the local host only (`isLocalHost`).
import fs from "fs/promises";
import { platform } from "nsh";
import { FileDialog, type OpenFolderOptions } from "nsh/desktop";
import { windowless } from "../window/windowless";

export interface PickFolderOptions {
  /** The panel's message. */
  prompt?: string;
  /** The folder the panel opens at: an absolute path. A missing one opens the panel at its default. */
  defaultPath?: string;
}

/** What the picker reaches the system through; tests replace it (`configureFolderPicker`). */
export interface FolderPickerDeps {
  /** `FileDialog.openFolder`. */
  openFolder(options: OpenFolderOptions): Promise<string | null>;
  /** `fs/promises`' `stat`. */
  stat(path: string): Promise<unknown>;
  /** The platform the app runs as (`platform.os`, `"macos"`); not `process.platform`, the runtime's machine. */
  platform(): string;
}

const systemDeps: FolderPickerDeps = {
  openFolder: (options) => FileDialog.openFolder(options),
  stat: (path) => fs.stat(path),
  platform: () => platform.os,
};

let deps: FolderPickerDeps = systemDeps;
let pending: Promise<string | null> | null = null;

/** Replaces the picker's system access (tests); returns a function that restores it. */
export function configureFolderPicker(overrides: Partial<FolderPickerDeps>): () => void {
  const previous = deps;
  deps = { ...deps, ...overrides };
  return () => {
    deps = previous;
  };
}

/** Whether this machine has the picker (macOS). */
export function folderPickerAvailable(): boolean {
  // Not in a browser, which has no folder paths.
  return !windowless && deps.platform() === "macos";
}

/**
 * Asks for a folder on this Mac: its absolute path without a trailing slash, or null when the user
 * cancels. A failed dialog rejects. A call while the panel is open gets that panel's answer.
 */
export function pickFolder(options: PickFolderOptions = {}): Promise<string | null> {
  if (pending) return pending;
  const picking = choose(options).finally(() => {
    if (pending === picking) pending = null;
  });
  pending = picking;
  return picking;
}

async function choose(options: PickFolderOptions): Promise<string | null> {
  if (!folderPickerAvailable()) {
    throw Object.assign(new Error("The folder picker needs macOS"), { code: "ERR_FEATURE_UNAVAILABLE_ON_PLATFORM" });
  }
  const directory = await startFolder(options.defaultPath);
  const path = await deps.openFolder({
    ...(options.prompt ? { title: options.prompt } : {}),
    buttonLabel: "Choose",
    ...(directory ? { directory } : {}),
  });
  // A folder's path without the trailing slash (except the root).
  return path && path.length > 1 ? path.replace(/\/+$/, "") : path;
}

/**
 * The start folder, unless it is gone or relative (`FileDialog` rejects a relative one). A path the app may
 * not read is passed on: the panel decides.
 */
async function startFolder(path: string | undefined): Promise<string | undefined> {
  if (!path?.startsWith("/")) return undefined;
  try {
    await deps.stat(path);
  } catch (cause) {
    if ((cause as { code?: string }).code === "ENOENT") return undefined;
  }
  return path;
}
