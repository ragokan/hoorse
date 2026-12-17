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
  fallback: ReturnType<typeof setInterval> | null;
  logger?: Logger;
  files: Map<string, ObservedFile>;
}

const nodeDependencies: FileObserverDependencies = {
  watchDirectory(directory, onChange, onError) {
    const watcher: FSWatcher = watch(directory, (_event, filename) => {
      onChange(filename === null ? null : filename.toString());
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
    const initial = await getExplorerFileVersion({
      root: input.cwd,
      relativePath: input.path,
    });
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
        observed?.listeners.delete(listener);
        if (observed && observed.listeners.size === 0) {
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
    for (const directory of this.directories.values()) {
      directory.watcher?.close();
      if (directory.fallback) {
        this.dependencies.clearInterval(directory.fallback);
        this.fallbacks--;
        directory.logger?.debug(
          { code: "files.observation.polling_stopped", fallbackActive: this.fallbacks },
          "File observation polling stopped",
        );
      }
    }
    for (const observed of this.observed.values()) {
      if (observed.debounce) this.dependencies.clearTimeout(observed.debounce);
    }
    this.observed.clear();
    this.directories.clear();
  }

  private watchFile(target: string, observed: ObservedFile): void {
    let directory = this.directories.get(observed.directory);
    if (!directory) {
      directory = {
        watcher: null,
        fallback: null,
        logger: observed.logger,
        files: new Map(),
      };
      this.directories.set(observed.directory, directory);
      this.startWatching(observed.directory, directory);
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
    if (directory.fallback) return;
    this.fallbacks++;
    directory.logger?.info(
      { code: "files.observation.polling", fallbackActive: this.fallbacks, intervalMs: 5000 },
      "File observation switched to polling",
    );
    directory.fallback = this.dependencies.setInterval(async () => {
      const current = this.directories.get(directoryPath);
      if (!current) return;
      await Promise.all(
        [...current.files].map(([target, observed]) => this.restate(target, observed)),
      );
    }, 5_000);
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
    directory.watcher?.close();
    if (directory.fallback) {
      this.dependencies.clearInterval(directory.fallback);
      this.fallbacks--;
      directory.logger?.debug(
        { code: "files.observation.polling_stopped", fallbackActive: this.fallbacks },
        "File observation polling stopped",
      );
    }
    directory.watcher = null;
    directory.fallback = null;
    this.directories.delete(observed.directory);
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
