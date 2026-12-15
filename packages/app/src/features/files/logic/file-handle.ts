// PanelFile, the deletion error and FileHandle: one file tab target's file, its stat for choosing a
// panel, and the read-only PanelFile every panel reads through. The host adapter is
// state/file-session.ts.

/**
 * The file a file panel shows. Stable for the life of the tab's target. The stat fields hold the
 * latest version Hoorse knows; `watch` is how a panel learns they changed.
 */
export interface PanelFile {
  /** Absolute path on the host. */
  readonly path: string;
  readonly name: string;
  /** Lowercase, without the dot; empty when the name has none. */
  readonly extension: string;
  readonly size: number;
  readonly modifiedAt: string;
  readonly mimeType: string;
  /** Reads the file as UTF-8, without a byte order mark. */
  readText(): Promise<string>;
  readBytes(): Promise<Uint8Array>;
  /**
   * A local URL of the file's current bytes, for images. It stays valid until a URL of a newer
   * version resolves or the tab closes.
   */
  url(): Promise<string>;
  /**
   * Calls `listener` when the file changes on disk or is deleted. This handle's own reads do not
   * notify. A deletion is reported once a read confirms it; the panel stays mounted. Returns the
   * unsubscribe function.
   */
  watch(listener: (event: PanelFileEvent) => void): () => void;
}

/** What happened to the file on disk. */
export type PanelFileEvent = { type: "changed" } | { type: "deleted" };

/** The file was deleted on disk. */
export class FileDeletedError extends Error {
  constructor(message = "The file was deleted.") {
    super(message);
    this.name = "FileDeletedError";
  }
}

export interface FileTarget {
  cwd: string;
  path: string;
}

type FileKind = "text" | "image" | "binary";

/** A version the session has classified, so a panel can be chosen before the file is read. */
export interface FileStat {
  status: "ready";
  size: number;
  modifiedAt: string;
  revision?: string;
  kind: FileKind;
  mimeType: string;
}

export type FileObservation = FileStat | { status: "missing" } | { status: "error"; error: string };

export interface FileContents {
  bytes: Uint8Array;
  size: number;
  modifiedAt: string;
  revision?: string;
}

/** What a handle needs from the host (state/file-session.ts). */
export interface FileSession {
  observe(target: FileTarget, onObservation: (observation: FileObservation) => void): Promise<{ initial: FileObservation; unsubscribe(): void }>;
  read(target: FileTarget): Promise<FileContents>;
  createUrl(input: { target: FileTarget; bytes: Uint8Array; mimeType: string }): Promise<{ url: string; release(): void }>;
}

export type FileHandleSnapshot = { status: "loading" } | FileStat | { status: "missing" } | { status: "error"; error: string };

interface Version {
  size: number;
  modifiedAt: string;
  revision?: string;
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Decodes UTF-8 without a byte order mark (utils/decode-utf8.ts). */
function decodeUtf8(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes);
}

/**
 * One file tab target's file: its stat for choosing a panel, and the read-only `PanelFile` every
 * panel reads through. Changes on disk reach `watch` listeners once per version; versions this
 * handle has read itself do not.
 *
 * Once the file has a stat, the snapshot keeps it: the mounted panel keeps what it shows, and
 * learns about a deletion from `watch`. A deletion is reported only after a read confirms it, so a
 * program that removes the file and writes it back does not look like one.
 */
export class FileHandle {
  readonly file: PanelFile;
  private readonly listeners = new Set<() => void>();
  private readonly watchers = new Set<(event: PanelFileEvent) => void>();
  private snapshot: FileHandleSnapshot = { status: "loading" };
  private stat: FileStat | null = null;
  private latest: FileObservation | null = null;
  private base: Version | null = null;
  /** Versions this handle has read, or told watchers about. */
  private readonly seen = new Set<string>();
  private deleted = false;
  private confirmingDeletion = false;
  private observing: { generation: number; unsubscribe: (() => void) | null } | null = null;
  private generation = 0;
  private currentUrl: { key: string; url: Promise<string>; release: () => void } | null = null;
  private disposed = false;

  constructor(
    private readonly session: FileSession,
    private readonly target: FileTarget,
    absolutePath: string,
  ) {
    const stat = () => this.stat;
    const name = absolutePath.split(/[\\/]/).pop() ?? "";
    const dot = name.lastIndexOf(".");
    this.file = {
      path: absolutePath,
      name,
      extension: dot < 0 ? "" : name.slice(dot + 1).toLowerCase(),
      get size() {
        return stat()?.size ?? 0;
      },
      get modifiedAt() {
        return stat()?.modifiedAt ?? "";
      },
      get mimeType() {
        return stat()?.mimeType ?? "application/octet-stream";
      },
      readText: () => this.readText(),
      readBytes: () => this.readBytes(),
      url: () => this.url(),
      watch: (listener) => {
        this.watchers.add(listener);
        return () => this.watchers.delete(listener);
      },
    };
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): FileHandleSnapshot => this.snapshot;

  /** Observes the file while the tab is on screen. Coming back reports what changed meanwhile. */
  setObserving(observing: boolean): void {
    if (this.disposed || observing === (this.observing !== null)) return;
    if (!observing) {
      this.stopObserving();
      return;
    }
    const generation = ++this.generation;
    this.observing = { generation, unsubscribe: null };
    void this.observe(generation);
  }

  private async observe(generation: number): Promise<void> {
    let subscription: Awaited<ReturnType<FileSession["observe"]>>;
    try {
      subscription = await this.session.observe(this.target, (observation) => {
        if (this.observing?.generation === generation) this.receive(observation);
      });
    } catch (error) {
      if (this.observing?.generation !== generation) return;
      this.observing = null;
      this.setSnapshot({ status: "error", error: errorMessage(error) });
      return;
    }
    if (this.observing?.generation !== generation) {
      subscription.unsubscribe();
      return;
    }
    this.observing.unsubscribe = subscription.unsubscribe;
    this.receive(subscription.initial);
  }

  /** Observes again after a failure. */
  retry = (): void => {
    this.stopObserving();
    this.setObserving(true);
  };

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stopObserving();
    this.currentUrl?.release();
    this.currentUrl = null;
    this.listeners.clear();
    this.watchers.clear();
  }

  private stopObserving(): void {
    this.observing?.unsubscribe?.();
    this.observing = null;
  }

  private receive(observation: FileObservation): void {
    if (this.disposed) return;
    this.latest = observation;
    if (observation.status === "ready") {
      this.stat = observation;
      if (!this.base) this.adopt(observation);
      this.setSnapshot(observation);
    } else if (!this.stat) {
      this.setSnapshot(observation.status === "missing" ? { status: "missing" } : { status: "error", error: observation.error });
    }
    this.notifyChange(observation);
  }

  /** Tells watchers about a disk version this handle did not read itself. */
  private notifyChange(observation: FileObservation): void {
    if (observation.status === "error") return;
    if (observation.status === "missing") {
      if (!this.deleted) void this.confirmDeletion();
      return;
    }
    this.notifyVersion(observation);
  }

  private notifyVersion(version: Version): void {
    const key = versionKey(version);
    const restored = this.deleted;
    this.deleted = false;
    if (this.seen.has(key) && !restored) return;
    this.seen.add(key);
    this.emit({ type: "changed" });
  }

  private async confirmDeletion(): Promise<void> {
    if (this.confirmingDeletion) return;
    this.confirmingDeletion = true;
    let contents: FileContents | null = null;
    try {
      contents = await this.session.read(this.target);
    } catch {
      // The read failing is the confirmation.
    } finally {
      this.confirmingDeletion = false;
    }
    if (this.disposed || this.deleted) return;
    if (contents) {
      this.notifyVersion(contents);
      return;
    }
    if (this.latest?.status !== "missing") return;
    this.deleted = true;
    this.emit({ type: "deleted" });
  }

  private emit(event: PanelFileEvent): void {
    for (const watcher of [...this.watchers]) watcher(event);
  }

  private async readContents(): Promise<FileContents> {
    this.assertOpen();
    const contents = await this.session.read(this.target);
    this.assertOpen();
    this.adopt(contents);
    return contents;
  }

  private async readText(): Promise<string> {
    return decodeUtf8((await this.readContents()).bytes);
  }

  private async readBytes(): Promise<Uint8Array> {
    return (await this.readContents()).bytes;
  }

  private url(): Promise<string> {
    const current = this.currentUrl;
    if (current && this.stat && current.key === versionKey(this.stat)) return current.url;
    return this.createUrl();
  }

  private async createUrl(): Promise<string> {
    const contents = await this.readContents();
    const key = versionKey(contents);
    if (this.currentUrl?.key === key) return this.currentUrl.url;
    const created = await this.session.createUrl({ target: this.target, bytes: contents.bytes, mimeType: this.file.mimeType });
    if (this.disposed) {
      created.release();
      throw new Error("The file tab was closed.");
    }
    this.currentUrl?.release();
    this.currentUrl = { key, url: Promise.resolve(created.url), release: created.release };
    return created.url;
  }

  /** Records a version this handle read, so its observation does not notify. */
  private adopt(version: Version): void {
    this.base = { size: version.size, modifiedAt: version.modifiedAt, revision: version.revision };
    this.seen.add(versionKey(version));
    if (this.stat && versionKey(this.stat) !== versionKey(version)) {
      this.stat = { ...this.stat, ...this.base };
      this.setSnapshot(this.stat);
    }
  }

  private assertOpen(): void {
    if (this.disposed) throw new Error("The file tab was closed.");
  }

  private setSnapshot(snapshot: FileHandleSnapshot): void {
    if (sameSnapshot(this.snapshot, snapshot)) return;
    this.snapshot = snapshot;
    for (const listener of [...this.listeners]) listener();
  }
}

function versionKey(version: Version): string {
  return version.revision ?? `${version.size}:${version.modifiedAt}`;
}

function sameSnapshot(current: FileHandleSnapshot, next: FileHandleSnapshot): boolean {
  if (current.status !== next.status) return false;
  if (current.status === "ready" && next.status === "ready") {
    return versionKey(current) === versionKey(next) && current.kind === next.kind && current.mimeType === next.mimeType;
  }
  if (current.status === "error" && next.status === "error") return current.error === next.error;
  return true;
}