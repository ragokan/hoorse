import { watch, type FSWatcher } from "node:fs";
import path from "node:path";
import type { FileVersion } from "@hoorse/protocol/messages";
import {
  getExplorerFileVersion,
  resolveExplorerFilePath,
  statExplorerFileVersion,
  type ExplorerFileStat,
} from "./service.js";
import type { Logger } from "../logger.js";

interface FileWatch {
  close(): void;
}

export interface FileObserverDependencies {
  watchDirectory(
    directory: string,
    onChange: (filename: string | null) => void,
    onError: () => void,
  ): FileWatch;
  setTimeout(callback: () => void | Promise<void>, delayMs: number): ReturnType<typeof setTimeout>;
  clearTimeout(handle: ReturnType<typeof setTimeout>): void;
  setInterval(
    callback: () => void | Promise<void>,
    delayMs: number,
  ): ReturnType<typeof setInterval>;
  clearInterval(handle: ReturnType<typeof setInterval>): void;
}

interface ObservedFile {
  cwd: string;
  path: string;
  basename: string;
  directory: string;
  listeners: Map<
    (version: FileVersion) => void,
    { cwd: string; path: string; fingerprint: string }
  >;
  debounce: ReturnType<typeof setTimeout> | null;
  logger?: Logger;
}

interface ObservedDirectory {
  watcher: FileWatch | null;
  /** Restats the files every 5 s: a watcher misses a removed ancestor, and may fail outright. */
  recheck: ReturnType<typeof setInterval>;
  /** The watcher failed, so the recheck is all there is. */
  polling: boolean;
  logger?: Logger;
  files: Map<string, ObservedFile>;
}

const nodeDependencies: FileObserverDependencies = {
  watchDirectory(directory, onChange, onError) {
    const watcher: FSWatcher = watch(directory, (_event, filename) => {
      onChange(filename);
    });
    watcher.on("error", onError);
    return watcher;
  },
  setTimeout,
  clearTimeout,
  setInterval,
  clearInterval,
};

export class FileObserver {
  private readonly dependencies: FileObserverDependencies;
  private readonly observed = new Map<string, ObservedFile>();
  private readonly directories = new Map<string, ObservedDirectory>();
  private fallbacks = 0;

  constructor(dependencies: FileObserverDependencies = nodeDependencies) {
    this.dependencies = dependencies;
  }

  async subscribe(
    input: { cwd: string; path: string },
    listener: (version: FileVersion) => void,
    logger?: Logger,
  ): Promise<{ initial: FileVersion; unsubscribe: () => void }> {
    const target = await resolveExplorerFilePath({ root: input.cwd, relativePath: input.path });
    // Watch before reading, so a change during the read is not missed.
    this.observe(target, input, logger);
    const initial = await getExplorerFileVersion({
      root: input.cwd,
      relativePath: input.path,
    });
    // The last listener may have left during the read, taking the watch with it.
    const observed = this.observe(target, input, logger);
    observed.listeners.set(listener, {
      cwd: initial.cwd,
      path: initial.path,
      fingerprint: fingerprint(initial),
    });

    let active = true;
    return {
      initial,
      unsubscribe: () => {
        if (!active) return;
        active = false;
        observed.listeners.delete(listener);
        if (observed.listeners.size === 0 && this.observed.get(target) === observed) {
          this.stopWatching(target, observed);
          this.observed.delete(target);
        }
      },
    };
  }

  /** Re-checks watched files at or under a removed path (a parent folder's removal may not reach their watcher). */
  recheckRemoved(targetPath: string): void {
    const prefix = targetPath.endsWith(path.sep) ? targetPath : `${targetPath}${path.sep}`;
    for (const [target, observed] of this.observed) {
      if (target === targetPath || target.startsWith(prefix)) void this.restate(target, observed);
    }
  }

  dispose(): void {
    for (const directory of this.directories.values()) this.closeDirectory(directory);
    for (const observed of this.observed.values()) {
      if (observed.debounce) this.dependencies.clearTimeout(observed.debounce);
    }
    this.observed.clear();
    this.directories.clear();
  }

  private observe(
    target: string,
    input: { cwd: string; path: string },
    logger: Logger | undefined,
  ): ObservedFile {
    let observed = this.observed.get(target);
    if (!observed) {
      observed = {
        cwd: input.cwd,
        path: input.path,
        basename: path.basename(target),
        directory: path.dirname(target),
        listeners: new Map(),
        debounce: null,
        logger,
      };
      this.observed.set(target, observed);
      this.watchFile(target, observed);
    }
    return observed;
  }

  private watchFile(target: string, observed: ObservedFile): void {
    const directoryPath = observed.directory;
    let directory = this.directories.get(directoryPath);
    if (!directory) {
      directory = {
        watcher: null,
        recheck: this.dependencies.setInterval(async () => {
          const current = this.directories.get(directoryPath);
          if (!current) return;
          await Promise.all([...current.files].map(([file, entry]) => this.restate(file, entry)));
        }, 5_000),
        polling: false,
        logger: observed.logger,
        files: new Map(),
      };
      this.directories.set(directoryPath, directory);
      this.startWatching(directoryPath, directory);
    }
    directory.files.set(target, observed);
  }

  private startWatching(directoryPath: string, directory: ObservedDirectory): void {
    try {
      directory.watcher = this.dependencies.watchDirectory(
        directoryPath,
        (filename) => {
          for (const [target, observed] of directory.files) {
            if (filename === null || filename === observed.basename) {
              this.scheduleRestat(target, observed);
            }
          }
        },
        () => this.useFallback(directoryPath),
      );
    } catch {
      this.useFallback(directoryPath);
    }
  }

  private useFallback(directoryPath: string): void {
    const directory = this.directories.get(directoryPath);
    if (!directory) return;
    directory.watcher?.close();
    directory.watcher = null;
    if (directory.polling) return;
    directory.polling = true;
    this.fallbacks++;
    directory.logger?.info(
      { code: "files.observation.polling", fallbackActive: this.fallbacks, intervalMs: 5000 },
      "File observation switched to polling",
    );
  }

  private scheduleRestat(target: string, observed: ObservedFile): void {
    if (observed.debounce) {
      this.dependencies.clearTimeout(observed.debounce);
    }
    observed.debounce = this.dependencies.setTimeout(() => {
      observed.debounce = null;
      return this.restate(target, observed);
    }, 50);
  }

  private async restate(target: string, observed: ObservedFile): Promise<void> {
    if (this.observed.get(target) !== observed) return;
    const stat = await statExplorerFileVersion({
      root: observed.cwd,
      relativePath: observed.path,
    });
    const currentFingerprint = statFingerprint(stat);
    if ([...observed.listeners.values()].every((sub) => sub.fingerprint === currentFingerprint))
      return;
    const version = await getExplorerFileVersion({
      root: observed.cwd,
      relativePath: observed.path,
    });
    const nextFingerprint = fingerprint(version);
    for (const [listener, subscription] of observed.listeners) {
      if (nextFingerprint === subscription.fingerprint) continue;
      subscription.fingerprint = nextFingerprint;
      listener({ ...version, cwd: subscription.cwd, path: subscription.path });
    }
  }

  private stopWatching(target: string, observed: ObservedFile): void {
    if (observed.debounce) this.dependencies.clearTimeout(observed.debounce);
    observed.debounce = null;
    const directory = this.directories.get(observed.directory);
    if (!directory) return;
    directory.files.delete(target);
    if (directory.files.size > 0) return;
    this.closeDirectory(directory);
    this.directories.delete(observed.directory);
  }

  private closeDirectory(directory: ObservedDirectory): void {
    directory.watcher?.close();
    directory.watcher = null;
    this.dependencies.clearInterval(directory.recheck);
    if (!directory.polling) return;
    this.fallbacks--;
    directory.logger?.debug(
      { code: "files.observation.polling_stopped", fallbackActive: this.fallbacks },
      "File observation polling stopped",
    );
  }
}

function fingerprint(version: FileVersion): string {
  if (version.status !== "ready") return version.status;
  return `${version.status}:${version.revision ?? `${version.size}:${version.modifiedAt}`}`;
}

function statFingerprint(stat: ExplorerFileStat): string {
  return stat.status === "ready" ? `ready:${stat.revision}` : stat.status;
}

export const folderFileObserver = new FileObserver();
