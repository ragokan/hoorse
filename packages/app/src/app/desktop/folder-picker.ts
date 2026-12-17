// A native folder picker on this Mac. NSH's `Picker.pickFolder` (v0.10) reads the folder's files (at most 100,
// else it rejects), returns no path to the folder and has no prompt or start folder, so this runs AppleScript's
// `choose folder` through `osascript` (capabilities.process.execute), whose panel has New Folder.
// The prompt and the default folder are arguments of the script's `run` handler, after `--`: no
// shell and no AppleScript quoting. It picks on the machine the app runs on, so offer it for the
// local host only (`isLocalHost`).
import { platform } from "nsh";
import { run, type CommandOutput, type RunOptions } from "process";
import { windowless } from "../window/windowless";

export interface PickFolderOptions {
  /** The panel's message. */
  prompt?: string;
  /** The folder the panel opens at: an absolute path. A missing one opens the panel at its default. */
  defaultPath?: string;
}

/** What the picker reaches the system through; tests replace it (`configureFolderPicker`). */
export interface FolderPickerDeps {
  /** `process.run`. */
  run(command: string, args: string[], options: RunOptions): Promise<CommandOutput>;
  /** The platform the app runs as (`platform.os`, `"macos"`); not `process.platform`, the runtime's machine. */
  platform(): string;
}

/** `choose folder` (item 1: the prompt, item 2: the default folder or ""). */
export const FOLDER_PICKER_SCRIPT: readonly string[] = [
  "on run argv",
  "set promptText to item 1 of argv",
  "set defaultPath to item 2 of argv",
  "set defaultFolder to missing value",
  'if defaultPath is not "" then',
  "try",
  "set defaultFolder to (POSIX file defaultPath) as alias",
  "end try",
  "end if",
  // osascript is a background process: bring its panel in front of the app's window.
  "activate",
  "if defaultFolder is missing value then",
  "set chosen to choose folder with prompt promptText",
  "else",
  "set chosen to choose folder with prompt promptText default location defaultFolder",
  "end if",
  "return POSIX path of chosen",
  "end run",
];

/** `run` stops a child after 30 s by default; the panel waits for the user (NSH's longest deadline). */
const NO_DEADLINE_MS = 4_294_967_295;

const systemDeps: FolderPickerDeps = {
  run: (command, args, options) => run(command, args, options),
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
  // Not in a browser, which runs no processes.
  return !windowless && deps.platform() === "macos";
}

/**
 * Asks for a folder on this Mac: its absolute path without a trailing slash, or null when the user
 * cancels (AppleScript error -128). Other failures reject: osascript not granted or missing, or
 * another AppleScript error. A call while the panel is open gets that panel's answer.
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
  const args = [...FOLDER_PICKER_SCRIPT.flatMap((line) => ["-e", line]), "--", options.prompt ?? "", options.defaultPath ?? ""];
  const out = await deps.run("osascript", args, { timeoutMs: NO_DEADLINE_MS });
  if (out.code === 0) {
    const path = out.stdout.replace(/\r?\n$/, "");
    if (!path.startsWith("/")) throw new Error(`The folder picker returned no folder: ${JSON.stringify(out.stdout)}`);
    // `POSIX path of` a folder ends in "/"; the returned path doesn't (except the root).
    return path.length > 1 ? path.replace(/\/+$/, "") : path;
  }
  const stderr = out.stderr.trim();
  // "0:17: execution error: User canceled. (-128)"
  if (/\(-128\)$/.test(stderr)) return null;
  const detail = stderr.replace(/^\d+:\d+: execution error: /, "") || (out.signal ? `osascript ended by ${out.signal}` : `osascript exited with ${out.code}`);
  throw new Error(`The folder picker failed: ${detail}`);
}