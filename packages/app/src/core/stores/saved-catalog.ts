// What this device keeps of one host, so the next launch shows it at once, connected or not:
// - the newest page of each open chat (cache/tail-store.ts);
// - the replica: the catalog, its pending cards, projects and folders (cache/replica-store.ts);
// - small values under a name (cache/kept-store.ts).
// All of it belongs to one person on one host. Another person's is dropped before it can show, and it goes with the
// host (docs/timeline-sync.md, "Persisted cache").
import { batch, signal, untracked, type Accessor, type Signal } from "nsh";
import type { KeptStore } from "../cache/kept-store";
import type { CachedReplica, ReplicaStore } from "../cache/replica-store";
import { CACHE_SAVE_INTERVAL_MS, CACHE_SAVE_QUIET_MS, type CachedSession, type TailStore } from "../cache/tail-store";
import { sameFolderIdentity, type SidebarFolderIdentity } from "../model/tree";
import type { CatalogProject, FormInfo, PermissionRequest, SessionInfo } from "../types";
import type { HostStore } from "./host-store";
import type { SessionTimeline } from "./session-timeline";

/** The host's own state, which a launch seeds from the replica and every save writes. */
interface CatalogState {
  sessions: Signal<ReadonlyMap<string, SessionInfo>>;
  permissions: Signal<ReadonlyMap<string, readonly PermissionRequest[]>>;
  forms: Signal<ReadonlyMap<string, readonly FormInfo[]>>;
  projects: Signal<readonly CatalogProject[]>;
  hidden: Signal<readonly string[]>;
  controlFolder: Signal<string | null>;
  /** By directory; `identity` is undefined after a failed read. */
  folders: Signal<ReadonlyMap<string, { identity: SidebarFolderIdentity | null | undefined }>>;
  answered: Signal<{ projects: boolean; control: boolean }>;
  readErrors: Accessor<{ projects: unknown; control: unknown; hidden: unknown }>;
}

export interface SavedStores {
  /** Null, or left out, where nothing is kept (fixtures, a Core that doesn't persist). */
  tails?: TailStore | null;
  replica?: ReplicaStore | null;
  kept?: KeptStore | null;
}

export class SavedCatalog {
  readonly tails: TailStore | null;
  private readonly replica: ReplicaStore | null;
  private readonly keptStore: KeptStore | null;
  /**
   * When the data shown was last known current (tracked): the replica's save time at a cold start, then the moment
   * the host went away, so an offline note can say how old it is. Null until a replica or a sync gives one.
   */
  readonly updatedAt = signal<number | null>(null);
  /** Whether a real catalog sync has landed (the replica seed stops applying then). */
  synced = false;
  /** The catalog changed in a way the next sync replaces anyway: written when the app hides or closes. */
  stale = false;
  /** Whether the hidden projects were read, or seeded. */
  private hiddenKnown = false;
  private invalidated = false;
  private seed: CachedReplica | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private savedAt = 0;
  /** Who the host's answers are for (Trustme: the signed-in person), once known (`setPerson`). */
  private person: string | undefined;
  /** The person the stored replica was saved for, as loaded. */
  private cachePerson: string | undefined;
  private readonly cacheDropped = new Set<() => void>();
  /** Open chats whose newest page changed since the last save. */
  private readonly tailDirty = new Set<SessionTimeline>();
  private tailTimer: ReturnType<typeof setTimeout> | undefined;
  private tailSavedAt = 0;
  private disposed = false;

  constructor(
    private readonly host: HostStore,
    private readonly state: CatalogState,
    stores: SavedStores,
  ) {
    this.tails = stores.tails ?? null;
    this.replica = stores.replica ?? null;
    this.keptStore = stores.kept ?? null;
  }

  /** Quitting or removing the host: what changed is saved now (a removal clears it after). */
  dispose(): void {
    void this.flushTails();
    void this.flush();
    this.disposed = true;
  }

  /** The app went behind: it may be closed before a spaced save is due. */
  appHidden(): void {
    void this.flushTails();
    if (this.timer !== undefined || this.stale) void this.flush();
  }

  /** The host went away: what is shown is as old as this moment; saved, so the next launch says so too. */
  hostLeft(): void {
    if (!this.synced) return;
    this.updatedAt.set(Date.now());
    this.save();
  }

  // ---- chat pages ----

  /** The page kept for the chat, only when it was stored at `updated` (the host's `time.updated`). */
  keptTail(sessionID: string, updated: number): Promise<CachedSession | null> {
    if (!this.tails) return Promise.resolve(null);
    return this.tails.get(sessionID, updated).catch((failure: unknown) => {
      console.warn("OpenCode stored chat pages could not be read", failure);
      return null;
    });
  }

  /**
   * An open chat's newest page changed: it is saved after a short quiet, and while it keeps changing
   * (a reply streaming) at most every `CACHE_SAVE_INTERVAL_MS`. A run's end (`ended`) saves after the
   * quiet alone: the page is final, and the quiet lets the chat's catalog record land, whose
   * `time.updated` the page is stored with.
   */
  noteTailChange(timeline: SessionTimeline, ended = false): void {
    if (!this.tails || this.disposed) return;
    this.tailDirty.add(timeline);
    if (this.tailTimer !== undefined && !ended) return;
    clearTimeout(this.tailTimer);
    const wait = ended ? CACHE_SAVE_QUIET_MS : Math.max(CACHE_SAVE_QUIET_MS, this.tailSavedAt + CACHE_SAVE_INTERVAL_MS - Date.now());
    this.tailTimer = setTimeout(() => void this.flushTails(), wait);
  }

  /** Saves every changed open chat's page now; resolves when the write settles. */
  flushTails(): Promise<void> {
    clearTimeout(this.tailTimer);
    this.tailTimer = undefined;
    return this.saveTails([...this.tailDirty]);
  }

  /** A chat is closing: a page not saved yet is saved now. */
  saveClosing(timeline: SessionTimeline): void {
    if (this.tailDirty.has(timeline)) void this.saveTails([timeline]);
  }

  private saveTails(timelines: readonly SessionTimeline[]): Promise<void> {
    if (!this.tails || !timelines.length) return Promise.resolve();
    for (const timeline of timelines) this.tailDirty.delete(timeline);
    const pages = timelines.flatMap((timeline) => timeline.cachedPage() ?? []);
    if (!pages.length) return Promise.resolve();
    this.tailSavedAt = Date.now();
    return this.tails.put(pages).catch((failure: unknown) => console.warn("OpenCode stored chat pages could not be written", failure));
  }

  // ---- whose cache it is ----

  /**
   * Who the host's answers are for. A cache saved for another person goes (pages, replica and kept values) before it
   * can show, and everything saved from here on is theirs. Trustme calls it with the signed-in person.
   */
  setPerson(person: string): void {
    if (this.person === person) return;
    this.person = person;
    if (this.cachePerson !== undefined && this.cachePerson !== person) this.dropOtherPersonsCache();
  }

  /** Calls `listener` when a cache saved for another person is dropped (values kept in memory go too); returns the stop. */
  onCacheDropped(listener: () => void): () => void {
    this.cacheDropped.add(listener);
    return () => this.cacheDropped.delete(listener);
  }

  private dropOtherPersonsCache() {
    void this.host.clearTails();
    for (const listener of [...this.cacheDropped]) listener();
  }

  /** `HostStore.clearTails`: everything kept goes, and so does what was seeded from it and is still shown. */
  clear(): Promise<void> {
    clearTimeout(this.tailTimer);
    this.tailTimer = undefined;
    this.tailDirty.clear();
    clearTimeout(this.timer);
    this.timer = undefined;
    this.invalidated = true;
    // After a sync the sessions shown are the host's, the ones it found as they were saved too.
    const landed = this.synced;
    this.synced = false;
    this.updatedAt.set(null);
    const seed = this.seed;
    if (seed) {
      batch(() => {
        if (!landed) {
          const sessions = new Map(this.state.sessions());
          for (const session of seed.catalog) if (sessions.get(session.id) === session) sessions.delete(session.id);
          this.state.sessions.set(sessions);
        }
        const answered = this.state.answered();
        const projectsSeeded = seed.projects !== undefined && this.state.projects() === seed.projects;
        const controlSeeded = seed.controlFolder !== undefined && this.state.controlFolder() === seed.controlFolder;
        if (seed.projects !== undefined && projectsSeeded) this.state.projects.set([]);
        if (seed.controlFolder !== undefined && controlSeeded) this.state.controlFolder.set(null);
        if (seed.hiddenProjectIDs !== undefined && this.state.hidden() === seed.hiddenProjectIDs) {
          this.state.hidden.set([]);
          this.hiddenKnown = false;
        }
        if (seed.folders !== undefined) {
          const next = new Map(this.state.folders());
          let changed = false;
          for (const [directory, identity] of Object.entries(seed.folders)) {
            const entry = next.get(directory);
            if (entry && sameFolderIdentity(entry.identity, identity)) {
              next.delete(directory);
              changed = true;
            }
          }
          if (changed) this.state.folders.set(next);
        }
        let nextAnswered = answered;
        if (answered.projects && projectsSeeded) nextAnswered = { ...nextAnswered, projects: false };
        if (answered.control && controlSeeded) nextAnswered = { ...nextAnswered, control: false };
        if (nextAnswered !== answered) this.state.answered.set(nextAnswered);
        this.clearSeededInputs();
      });
    }
    this.cachePerson = undefined;
    const replicaCleared = Promise.all([this.replica?.clear(), this.keptStore?.clear()]).then(() => undefined).catch((failure: unknown) => console.warn("OpenCode stored replica could not be removed", failure));
    if (!this.tails) return replicaCleared;
    return Promise.all([this.tails.clear(), replicaCleared]).then(() => undefined).catch((failure: unknown) => console.warn("OpenCode stored chat pages could not be removed", failure));
  }

  // ---- values under a name ----

  /** What `keep` stored under `name` for this person, or null. */
  kept<Value>(name: string): Promise<Value | null> {
    return this.keptStore ? this.keptStore.load<Value>(name, this.person) : Promise.resolve(null);
  }

  /** Keeps `value` under `name` for an offline launch (nothing happens where nothing is kept). */
  keep(name: string, value: unknown): void {
    void this.keptStore?.save(name, value, this.person).catch((failure: unknown) => console.warn("OpenCode kept value could not be written", failure));
  }

  // ---- the replica ----

  /** Seeds the catalog, pending cards and sidebar reads from the stored replica, unless a real sync landed first. */
  async load(): Promise<void> {
    const replica = await this.replica?.load().catch(() => null);
    if (!replica || this.disposed || this.synced || this.invalidated) return;
    this.cachePerson = replica.person;
    // Saved for another person: never shown, and removed.
    if (replica.person !== undefined && this.person !== undefined && replica.person !== this.person) {
      this.dropOtherPersonsCache();
      return;
    }
    const held = <Value,>(state: { (): Value; set(value: Value): void }) => {
      const value = untracked(state);
      return () => state.set(value);
    };
    const undo = [
      held(this.updatedAt),
      held(this.state.sessions),
      held(this.state.permissions),
      held(this.state.forms),
      held(this.state.projects),
      held(this.state.controlFolder),
      held(this.state.hidden),
      held(this.state.folders),
      held(this.state.answered),
    ];
    const hiddenKnown = this.hiddenKnown;
    try {
      batch(() => this.show(replica));
      // Coming online goes over the folders: a record without one must show now, while the file can still go.
      this.host.activeCatalogFolders();
      // A chat a screen opened before the replica was read had no catalog entry to check its kept page against.
      this.host.chats.seedKept();
    } catch (error) {
      // Saved in a shape this build cannot read: the file goes, and the host is read as on a first start.
      console.warn("OpenCode stored replica could not be used", error);
      this.seed = null;
      this.hiddenKnown = hiddenKnown;
      batch(() => undo.forEach((restore) => restore()));
      await this.replica?.clear().catch(() => {});
    }
  }

  private show(saved: CachedReplica) {
    // What a broken file trips over comes first: nothing of it shows then.
    const replica = { ...saved, projects: saved.projects?.map((project) => ({ ...project, sandboxes: project.sandboxes ?? [] })) };
    const sessions = new Map(replica.catalog.map((session) => [session.id, session]));
    const folders = new Map(Object.entries(replica.folders ?? {}).map(([directory, identity]) => [directory, { identity }]));
    const permissions = new Map<string, readonly PermissionRequest[]>();
    const forms = new Map<string, readonly FormInfo[]>();
    for (const [sessionID, entry] of Object.entries(replica.pending)) {
      if (entry.permissions.length) permissions.set(sessionID, entry.permissions);
      if (entry.forms.length) forms.set(sessionID, entry.forms);
    }
    this.seed = replica;
    if (replica.at !== undefined && this.updatedAt() === null) this.updatedAt.set(replica.at);
    if (sessions.size && this.state.sessions().size === 0) this.state.sessions.set(sessions);
    if (permissions.size && this.state.permissions().size === 0) this.state.permissions.set(permissions);
    if (forms.size && this.state.forms().size === 0) this.state.forms.set(forms);
    if (replica.projects !== undefined) {
      if (this.state.projects().length === 0) this.state.projects.set(replica.projects);
      this.host.markFoldersAnswered("projects");
    }
    if (replica.controlFolder !== undefined) {
      if (this.state.controlFolder() === null) this.state.controlFolder.set(replica.controlFolder);
      this.host.markFoldersAnswered("control");
    }
    if (replica.hiddenProjectIDs !== undefined && this.state.hidden().length === 0) this.setHidden(replica.hiddenProjectIDs);
    if (folders.size && this.state.folders().size === 0) this.state.folders.set(folders);
  }

  /** Removes unconfirmed offline cards when the connection identity changes. */
  private clearSeededInputs(): void {
    const seed = this.seed;
    if (!seed) return;
    this.seed = null;
    batch(() => {
      for (const [id, entry] of Object.entries(seed.pending)) {
        this.host.setSessionInputs(
          id,
          this.state.permissions().get(id) === entry.permissions ? [] : null,
          this.state.forms().get(id) === entry.forms ? [] : null,
        );
      }
    });
  }

  /** The seeded cards of a session, until a read confirmed or replaced them. */
  seededInputs(sessionID: string): CachedReplica["pending"][string] | undefined {
    return this.seed?.pending[sessionID];
  }

  /** The pending cards were read: the seed is done with, unless a guarded session still shows its own. */
  inputsRead(): void {
    const { seed } = this;
    if (!seed) return;
    const shown = Object.entries(seed.pending).some(
      ([id, entry]) => this.state.permissions().get(id) === entry.permissions || this.state.forms().get(id) === entry.forms,
    );
    if (!shown) this.seed = null;
  }

  setHidden(ids: readonly string[]): void {
    this.hiddenKnown = true;
    this.state.hidden.set(ids);
  }

  /** Keeps the replica current (debounced): the catalog and pending cards as they stand now. */
  save(spaced = false): void {
    if (!this.replica || this.disposed) return;
    // A spaced save never pushes back one already due.
    if (spaced && this.timer !== undefined) return;
    clearTimeout(this.timer);
    const wait = spaced ? Math.max(250, this.savedAt + CACHE_SAVE_INTERVAL_MS - Date.now()) : 250;
    this.timer = setTimeout(() => void this.flush(), wait);
  }

  /**
   * The catalog changed after its sync, in the sessions `changed`. Only a change the next launch would show
   * wrong schedules a save (spaced like the chat pages): a session added, removed, archived, unarchived or
   * renamed. Usage and run events change the catalog all the time and the next sync replaces what they
   * changed, so they only leave the replica stale.
   */
  noteCatalogChange(previous: ReadonlyMap<string, SessionInfo>, catalog: ReadonlyMap<string, SessionInfo>, changed: readonly string[]): void {
    const lasting = changed.some((id) => {
      const before = previous.get(id);
      const after = catalog.get(id);
      if (!before || !after) return before !== after;
      return before.title !== after.title || !before.time.archived !== !after.time.archived;
    });
    if (lasting) this.save(true);
    else this.stale = true;
  }

  private async flush(): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.replica || this.disposed || !this.synced) return;
    this.savedAt = Date.now();
    this.stale = false;
    const replica: CachedReplica = untracked(() => {
      const pending: Record<string, { permissions: readonly PermissionRequest[]; forms: readonly FormInfo[] }> = {};
      for (const [sessionID, permissions] of this.state.permissions())
        pending[sessionID] = { permissions, forms: pending[sessionID]?.forms ?? [] };
      for (const [sessionID, forms] of this.state.forms())
        pending[sessionID] = { permissions: pending[sessionID]?.permissions ?? [], forms };
      const catalog = [...this.state.sessions().values()];
      const answered = this.state.answered();
      const errors = this.state.readErrors();
      // A read that has not answered (or failed) saves nothing: a seed of its empty start would release rows
      // against no projects after the next restart, then jump when the real answer lands.
      const projects = answered.projects && !errors.projects ? [...this.state.projects()] : undefined;
      const controlFolder = answered.control && !errors.control ? this.state.controlFolder() : undefined;
      const hiddenProjectIDs = this.hiddenKnown && !errors.hidden ? [...this.state.hidden()] : undefined;
      // Only folders something still names (a catalog session, a project folder, the control folder), so a
      // removed folder is not resolved again at every start.
      const named = new Set<string>();
      for (const session of catalog) if (session.location?.directory) named.add(session.location.directory);
      for (const project of this.state.projects()) {
        named.add(project.canonical);
        for (const sandbox of project.sandboxes) named.add(sandbox);
      }
      if (this.state.controlFolder()) named.add(this.state.controlFolder()!);
      const folders: Record<string, SidebarFolderIdentity | null> = {};
      for (const [directory, entry] of this.state.folders()) {
        if (entry.identity !== undefined && named.has(directory)) folders[directory] = entry.identity;
      }
      // Connected, the data is current now; away, it is as old as when the host went.
      const at = this.host.connected() ? Date.now() : (this.updatedAt() ?? undefined);
      if (at !== undefined && this.host.connected()) this.updatedAt.set(at);
      return { catalog, pending, projects, folders, hiddenProjectIDs, controlFolder, ...(at !== undefined ? { at } : {}), ...(this.person !== undefined ? { person: this.person } : {}) };
    });
    await this.replica.save(replica).catch((failure: unknown) =>
      console.warn("OpenCode stored replica could not be written", failure),
    );
  }
}
