// A Settings page read: `info.get` first (the control folder, whose event tier is leased while
// retained), then the page's own read; re-read on the page's events plus `config.updated`, a reset
// reads again, a disconnect keeps the value.
import { signal, type Accessor } from "nsh";
import type { OpenCodeApi } from "../api";
import type { HostStore } from "../stores/host-store";
import { ExtResource, HostResources, type ReadState, type Retainable } from "./resource";

/** `info.get`'s control folder: host-wide reads and writes run there. */
export async function readControlFolder(api: OpenCodeApi, signal?: AbortSignal): Promise<string> {
  const info = await api.info(signal);
  if (!info || typeof info.controlFolder !== "string") throw new Error("OpenCode returned no control folder.");
  return info.controlFolder;
}

export type SettingsLoad<T> = (api: OpenCodeApi, signal: AbortSignal, controlFolder: string) => Promise<T>;

export class SettingsResource<T> implements Retainable {
  readonly resource: ExtResource<T>;
  private readonly folderSignal = signal<string | null>(null);
  private readonly binding: HostResources;

  constructor(
    readonly host: HostStore,
    key: string,
    load: SettingsLoad<T>,
    events: readonly string[],
    /** A folder the page reads for (its event tier is leased too). */
    readonly directory?: string,
  ) {
    this.resource = new ExtResource(key, async (abort) => {
      const folder = host.controlFolder() ?? (await readControlFolder(host.api, abort));
      if (abort.aborted) throw abort.reason;
      this.folderSignal.set(folder);
      this.binding.leaseFolder(folder);
      return load(host.api, abort, folder);
    });
    this.binding = new HostResources(host, [this.resource], {
      events: new Set([...events, "config.updated"]),
      folders: () => (directory ? [directory] : []),
    });
  }

  /** The control folder from the last read, else the host's (tracked). */
  readonly controlFolder: Accessor<string | null> = () => this.folderSignal() ?? this.host.controlFolder();
  readonly state: Accessor<ReadState<T>> = () => this.resource.state();
  readonly data: Accessor<T | undefined> = () => this.resource.data();

  retain(): () => void {
    return this.binding.retain();
  }

  refresh(): Promise<void> {
    return this.resource.refresh();
  }

  /** Reads now (retaining while it runs) and resolves with the value. */
  load(): Promise<T> {
    const release = this.retain();
    return this.resource.load().finally(release);
  }
}
