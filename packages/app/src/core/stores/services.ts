// Files and git: thin typed APIs over the daemon (files use the daemon's binary services; git
// reads OpenCode's native VCS routes). See docs/client-api.md §5.12-5.13.
import type { FileDiffInfo } from "@opencode/client";
import type {
  GitBranchCheckoutPayload,
  GitBranchesPayload,
  GitCommitDiffPayload,
  GitCommitPayload,
  GitCommitsPayload,
  GitDiffPayload,
  GitMutationPayload,
  GitStashPayload,
  GitReposPayload,
  GitWorktreeUnreachablePayload,
  GitStatusPayload,
  GitSyncPayload,
} from "@hoorse/protocol/git";
import type { OpenCodeApi } from "../api";
import { parseVcsInfo, type VcsDiffMode, type VcsInfo } from "../model/git";
import type { DirectoryListing, EventFrame, FileContent, FileVersion, HostTransport } from "../transport";

/** A `find` result: a path relative to the searched folder. */
export interface FoundEntry {
  path: string;
  kind: "file" | "directory";
}

export interface FileDownload {
  token: string;
  fileName: string | null;
  mimeType: string | null;
  size: number | null;
  /** The file, folder-relative, as the daemon resolved it. */
  path: string;
  /**
   * `http(s)://host:port/api/files/download?token=…` (the token authenticates it), or null when
   * the host has no direct HTTP endpoint: then read the bytes with `files.read`, as the app does.
   */
  url: string | null;
}

export interface FileWatch {
  /** The version when the watch started (`ready`, `missing` or `error`). */
  initial: FileVersion;
  stop(): void;
}

/**
 * What changed in a folder's tree, so a file tree can re-list `directories` (folder-relative
 * listing paths, "." for the root). The daemon has no directory watch: these come from watched
 * files appearing, changing or vanishing.
 */
export interface FileTreeChange {
  cwd: string;
  kind: "written" | "appeared" | "disappeared";
  path: string;
  directories: string[];
}

export interface FindOptions {
  /** Default 100 (the app's filter limit). */
  limit?: number;
  /** Default true. */
  includeFiles?: boolean;
  /** Default true. */
  includeDirectories?: boolean;
  matchMode?: "fuzzy" | "suffix";
}

export interface FilesApi {
  /** Lists `path` (relative to `cwd`, or absolute). */
  list(cwd: string, path: string): Promise<DirectoryListing>;
  /** What a path is (`~` is the home folder), throwing the daemon's refusal. Reads and lists nothing. */
  stat(cwd: string, path: string): Promise<"file" | "directory">;
  /** Reads a file's bytes (streamed; `maxBytes` caps it). `text(content)` decodes UTF-8. */
  read(
    cwd: string,
    path: string,
    maxBytes?: number,
    onProgress?: (receivedBytes: number, totalBytes: number) => void,
  ): Promise<FileContent>;
  text(content: FileContent): string;
  /**
   * Files and folders under `cwd` matching `query` (daemon `getDirectorySuggestions`), ranked.
   * `cwd` goes with the request only when given, as the app sends it (the Files filter and file
   * links name the folder); without one (null, undefined or "") the daemon searches the home folder
   * and answers absolute paths, as Add project's search by name does (`host.suggestDirectories`).
   */
  find(cwd: string | null | undefined, query: string, options?: FindOptions): Promise<FoundEntry[]>;
  /** A one-time download token for a file (throws the daemon's error when it refuses). */
  downloadToken(cwd: string, path: string): Promise<FileDownload>;
  /**
   * Deletes a file or folder (`fs.entry.delete`), throwing the daemon's refusal (the project root,
   * paths outside it, symlink escapes).
   */
  delete(cwd: string, path: string): Promise<void>;
  /** Live versions of one file (`fs.file.subscribe`); survives reconnects. */
  watch(cwd: string, path: string, onVersion: (version: FileVersion) => void): Promise<FileWatch>;
  /** Tree changes on this host (see `FileTreeChange`). */
  onTreeChange(listener: (change: FileTreeChange) => void): () => void;
}

/** The daemon reserves a leading `~` for the home folder. */
export function escapeExplorerPath(path: string): string {
  return path === "~" || path.startsWith("~/") ? `./${path}` : path;
}

/** The listing that shows `path`. */
export function parentExplorerPath(path: string): string {
  const normalized = path.replace(/^\.\/+/, "").replace(/\/+$/, "");
  const separator = normalized.lastIndexOf("/");
  return separator > 0 ? normalized.slice(0, separator) : separator === 0 ? "/" : ".";
}

/** The bytes as standard base64, in one native call (NSH's Buffer). */
export function bytesToBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}

export function createFilesApi(transport: HostTransport): FilesApi {
  const listeners = new Set<(change: FileTreeChange) => void>();
  const emit = (change: FileTreeChange) => {
    for (const listener of [...listeners]) listener(change);
  };
  const dirs = (...paths: string[]) => [...new Set(paths.map(parentExplorerPath))];
  return {
    list: (cwd, path) => transport.listDirectory(cwd, path),
    stat: (cwd, path) => transport.statPath(cwd, path),
    read: (cwd, path, maxBytes, onProgress) => transport.readFile(cwd, path, maxBytes, onProgress),
    text: (content) => new TextDecoder().decode(content.bytes),

    async find(cwd, query, options = {}) {
      const result = await transport.getDirectorySuggestions({
        ...(cwd ? { cwd } : {}),
        query,
        includeFiles: options.includeFiles ?? true,
        includeDirectories: options.includeDirectories ?? true,
        limit: options.limit ?? 100,
        ...(options.matchMode ? { matchMode: options.matchMode } : {}),
      });
      if (result.error) throw new Error(result.error);
      return result.entries.map((entry) => ({ path: entry.path, kind: entry.kind }));
    },
    async delete(cwd, path) {
      const response = await transport.deleteEntry({ cwd, path: escapeExplorerPath(path) });
      if (!response.success) throw new Error(response.error ?? "Failed to delete.");
    },
    async downloadToken(cwd, path) {
      const response = await transport.requestDownloadToken(cwd, escapeExplorerPath(path));
      if (response.error || !response.token) throw new Error(response.error ?? "Failed to request download token.");
      const base = transport.downloadBaseUrl?.() ?? null;
      return {
        token: response.token,
        fileName: response.fileName,
        mimeType: response.mimeType,
        size: response.size,
        path: response.path,
        url: base ? `${base}/api/files/download?token=${encodeURIComponent(response.token)}` : null,
      };
    },
    async watch(cwd, path, onVersion) {
      let last: FileVersion | null = null;
      const seen = (version: FileVersion) => {
        const previous = last;
        last = version;
        if (!previous) return;
        const directories = dirs(path);
        if (previous.status !== "ready" && version.status === "ready") emit({ cwd, kind: "appeared", path, directories });
        else if (previous.status === "ready" && version.status === "missing")
          emit({ cwd, kind: "disappeared", path, directories });
        else if (
          previous.status === "ready" &&
          version.status === "ready" &&
          (previous.revision !== version.revision || previous.modifiedAt !== version.modifiedAt)
        )
          emit({ cwd, kind: "written", path, directories });
      };
      let stopped = false;
      const subscription = await transport.subscribeFile({ cwd, path: escapeExplorerPath(path) }, (version) => {
        if (stopped) return;
        seen(version);
        onVersion(version);
      });
      seen(subscription.initial);
      return {
        initial: subscription.initial,
        stop() {
          if (stopped) return;
          stopped = true;
          void subscription.unsubscribe().catch(() => {});
        },
      };
    },
    onTreeChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
/** `GET /api/vcs/diff`'s query (the app sends `untracked: "files"`; `true` means the same). */
export interface GitDiffOptions {
  mode?: VcsDiffMode | string;
  /** The ref branch and committed modes compare against. */
  base?: string;
  context?: number;
  untracked?: boolean | "files" | "folders";
  signal?: AbortSignal;
}

/** The composer's +N −M pill: a folder's branch diff totals. */
export interface FolderDiffStat {
  additions: number;
  deletions: number;
}

/** The pill's `vcs.diff` query. */
export const FOLDER_DIFF_QUERY = { mode: "branch", untracked: "files", context: 0 } as const;

/**
 * Per-folder git: OpenCode's native VCS reads, typed. Every method takes the folder first
 * (`location[directory]`). It serves only the composer's +N −M pill (`activatedInfo` + `diffStat`, or
 * `folderDiffStat`) and the branch labels (`info`).
 */
export interface GitApi {
  /** `GET /api/vcs`, as sent (see `info` for it typed). */
  vcs(directory: string): Promise<unknown>;
  /**
   * `GET /api/vcs/diff`: files with patches for `mode` (default "working"), untracked files listed.
   * The pill reads it through `diffStat`.
   */
  diff(directory: string, options?: GitDiffOptions): Promise<FileDiffInfo[]>;

  /** `GET /api/vcs`: the provider ("git" in a repository) and the current and default branch. */
  info(directory: string, signal?: AbortSignal): Promise<VcsInfo>;
  /**
   * `info`, read again once when the first answer has no current branch: a cold read can come
   * back empty while OpenCode finishes repository detection, so wait for `plugin.updated` or one
   * second first.
   */
  activatedInfo(directory: string, signal?: AbortSignal): Promise<VcsInfo>;
  /**
   * The composer's +N −M pill: `vcs.diff { mode: "branch", untracked: "files", context: 0 }`
   * summed (`sidebarDiffQuery`). An empty first read waits for activation as `activatedInfo` and
   * reads once more. Read it only where `activatedInfo`'s provider is "git".
    */
  diffStat(directory: string, signal?: AbortSignal): Promise<FolderDiffStat>;
  /**
   * The pill as the composer shows it: null outside a git repository or without changed lines,
   * else `diffStat`.
   */
  folderDiffStat(directory: string, signal?: AbortSignal): Promise<FolderDiffStat | null>;
  /**
   * `GET /api/vcs/status` as one string to compare with the last: each uncommitted file's counts,
   * about 90 bytes a file. The pill reads the diff again when it changes.
   */
  statusProbe(directory: string, signal?: AbortSignal): Promise<string>;

  /** The repositories in or around a folder: the containing repo (if any) and nested repos (bounded). */
  repos(directory: string, options?: { refresh?: boolean }): Promise<GitReposPayload>;
  /** The commits removing a worktree would lose, and a free branch name to keep them under. */
  unreachableCommits(directory: string): Promise<GitWorktreeUnreachablePayload>;
  // The daemon's `git.*` RPCs (packages/protocol/src/git.ts): exact status/staged split, per-file
  // bounded patches, staging, discard (after confirmation), commit, branches, stashes and sync.
  /** Branch, upstream, ahead/behind and per-file index/worktree state (no patches). */
  status(directory: string): Promise<GitStatusPayload>;
  /** One file's bounded patch against the index (`staged`) or the working tree. */
  fileDiff(
    directory: string,
    path: string,
    options: { staged: boolean; originalPath?: string; context?: number; ignoreWhitespace?: boolean },
  ): Promise<GitDiffPayload>;
  branches(directory: string, options?: { search?: string; limit?: number }): Promise<GitBranchesPayload>;
  commits(directory: string, options?: { base?: string; limit?: number }): Promise<GitCommitsPayload>;
  commitDiff(directory: string, sha: string): Promise<GitCommitDiffPayload>;
  stage(directory: string, input: { paths?: string[]; all?: boolean }): Promise<GitMutationPayload>;
  unstage(directory: string, input: { paths?: string[]; all?: boolean }): Promise<GitMutationPayload>;
  /** Discard explicit paths. The UI must confirm with the user first; the daemon refuses untracked paths unless `untracked: true`. */
  discard(directory: string, input: { paths: string[]; untracked?: boolean; staged?: boolean }): Promise<GitMutationPayload>;
  commit(directory: string, input: { message: string; amend?: boolean }): Promise<GitCommitPayload>;
  checkoutBranch(
    directory: string,
    input: { branch: string; create?: boolean; startPoint?: string },
  ): Promise<GitBranchCheckoutPayload>;
  stash(directory: string, input: { action: "push" | "pop" | "find"; message?: string; entry?: string }): Promise<GitStashPayload>;
  sync(directory: string, action: "fetch" | "pull" | "push"): Promise<GitSyncPayload>;
}

/** What the activation wait listens to: the host's event hub (`HostStore.events`). */
export interface GitEventSource {
  subscribe(listener: (frame: EventFrame) => void): () => void;
}

/**
 * A cold VCS read can be empty while OpenCode finishes repository detection and plugin activation.
 * Wait once for `plugin.updated` (in this folder, or one without a location), or one second, before
 * reading again. Empty can also mean a clean folder (opencode/vcs-activation.ts).
 */
export function waitForVcsActivation(events: GitEventSource | undefined, directory: string, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    let unsubscribe = () => {};
    const stop = () => {
      clearTimeout(timer);
      unsubscribe();
      signal?.removeEventListener("abort", abort);
    };
    function finish() {
      stop();
      resolve();
    }
    function abort() {
      stop();
      const error = new Error("VCS read canceled");
      error.name = "AbortError";
      reject(error);
    }
    const timer = setTimeout(finish, 1000);
    unsubscribe =
      events?.subscribe((frame) => {
        if (frame.type !== "event" || frame.event.type !== "plugin.updated") return;
        const location = (frame.event as { location?: { directory?: string } }).location;
        if (!location?.directory || location.directory === directory) finish();
      }) ?? (() => {});
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
  });
}

export function createGitApi(api: OpenCodeApi, events?: GitEventSource, transport?: HostTransport): GitApi {
  const need = (): HostTransport => {
    if (!transport) throw new Error("Git actions are unavailable on this connection.");
    return transport;
  };
  const git: GitApi = {
    vcs: (directory) => api.vcs(directory),
    diff: async (directory, options = {}) => {
      const { signal, ...query } = options;
      return (await api.vcsDiff(directory, query, signal)).data;
    },

    info: async (directory, signal) => parseVcsInfo(await api.vcs(directory, signal)),
    async activatedInfo(directory, signal) {
      const first = await git.info(directory, signal);
      if (first.branch.current) return first;
      await waitForVcsActivation(events, directory, signal);
      return git.info(directory, signal);
    },
    async diffStat(directory, signal) {
      const read = () => git.diff(directory, { ...FOLDER_DIFF_QUERY, ...(signal ? { signal } : {}) });
      let result = await read();
      if (result.length === 0) {
        await waitForVcsActivation(events, directory, signal);
        result = await read();
      }
      return result.reduce(
        (total, file) => ({ additions: total.additions + file.additions, deletions: total.deletions + file.deletions }),
        { additions: 0, deletions: 0 },
      );
    },
    async folderDiffStat(directory, signal) {
      const info = await git.activatedInfo(directory, signal);
      if (info.provider !== "git") return null;
      const stat = await git.diffStat(directory, signal);
      return stat.additions > 0 || stat.deletions > 0 ? stat : null;
    },
    async statusProbe(directory, signal) {
      const { data } = await api.vcsStatus(directory, signal);
      return JSON.stringify(data);
    },
    repos: (directory, options) => need().gitRepos(directory, options),
    unreachableCommits: (directory) => need().gitUnreachableCommits(directory),
    status: (directory) => need().gitStatus(directory),
    fileDiff: (directory, path, options) => need().gitDiff({ directory, path, ...options }),
    branches: (directory, options) => need().gitBranches(directory, options),
    commits: (directory, options) => need().gitCommits(directory, options),
    commitDiff: (directory, sha) => need().gitCommitDiff(directory, sha),
    stage: (directory, input) => need().gitStage(directory, input),
    unstage: (directory, input) => need().gitUnstage(directory, input),
    discard: (directory, input) => need().gitDiscard(directory, input),
    commit: (directory, input) => need().gitCommit(directory, input),
    checkoutBranch: (directory, input) => need().gitCheckoutBranch(directory, input),
    stash: (directory, input) => need().gitStash(directory, input),
    sync: (directory, action) => need().gitSync(directory, action),
  };
  return git;
}
