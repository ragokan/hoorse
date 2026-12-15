// For the logic tests: the nshm's file calls (files.ts) over an in-memory folder tree, as the source's
// tests use a temporary directory. A folder at a file's path (`blockWithFolder`) fails reads and writes
// there the way the system does (EISDIR).
import type { DaemonFiles } from "./files";

export interface MemoryFiles extends DaemonFiles {
  files: Map<string, string>;
  modes: Map<string, number | null>;
  /** The names in `dir`, sorted (`readdir`). */
  list(dir: string): string[];
  /** Puts a folder where `path` is (`rm(file); mkdir(file)`). */
  blockWithFolder(path: string): void;
  /** Takes the folder at `path` away again (`rm(file, { recursive: true })`). */
  unblock(path: string): void;
}

export function memoryFiles(): MemoryFiles {
  const files = new Map<string, string>();
  const modes = new Map<string, number | null>();
  const folders = new Set<string>();
  const isFolder = (path: string) => folders.has(path);
  const parent = (path: string) => path.slice(0, path.lastIndexOf("/")) || "/";
  return {
    files,
    modes,
    async readTextFile(path) {
      if (isFolder(path)) throw new Error(`EISDIR: illegal operation on a directory, read`);
      return files.get(path) ?? null;
    },
    async writeTextFile(path, text, mode) {
      if (isFolder(path)) throw new Error(`EISDIR: ${path} is a directory`);
      files.set(path, text);
      modes.set(path, mode ?? null);
    },
    async rename(from, to) {
      const text = files.get(from);
      if (text === undefined) throw new Error(`ENOENT: no such file ${from}`);
      if (isFolder(to)) throw new Error(`EISDIR: ${to} is a directory`);
      files.delete(from);
      files.set(to, text);
      modes.set(to, modes.get(from) ?? null);
      modes.delete(from);
    },
    async removeFile(path) {
      if (isFolder(path)) throw new Error(`EISDIR: ${path} is a directory`);
      files.delete(path);
      modes.delete(path);
    },
    async makeDir() {},
    list(dir) {
      return [...files.keys(), ...folders]
        .filter((path) => parent(path) === dir)
        .map((path) => path.slice(dir.length + 1))
        .sort();
    },
    blockWithFolder(path) {
      files.delete(path);
      folders.add(path);
    },
    unblock(path) {
      folders.delete(path);
    },
  };
}
