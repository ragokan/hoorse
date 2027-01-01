// Everything for one host: the host-wide session catalog with live status, pending permissions
// and questions, projects, "done" marks, open timelines, folder catalogs, and
// every action. Reads the catalog (sessions + active + sessions.pending.list; projects.list
// folded; hidden; info) and applies the discovery-tier events. Also holds the app's
// per-session status inputs beyond the catalog: question audiences (native ancestry), usage
// limits, running jobs, folder identities, and whether the host is this Mac's daemon. The open chats are in
// chat-holds.ts, what the device keeps between launches in saved-catalog.ts, the statuses in host-status.ts.
import { batch, signal, untracked, type Accessor } from "nsh";
import type { FormCancelled, FormReplied } from "@opencode/client";
import { poolUsageLimitRetryAt } from "@hoorse/protocol/usage-limit";
import type { WorkResolveResponse, WorkSearchResponse, WorkSearchScope } from "@hoorse/protocol/work";
import { poolUsageLimitFromError } from "../model/usage-limit";
import { sameValue } from "../same-value";
import { ApiError, OpenCodeApi, errorMessage, isFolderMissingError, isNotFound, type ArchiveInspection, type KeptAnswer, type MarkEvent, type MarkRow, type MarkVersion } from "../api";
import { EventHub, type DemandLease, type LeaseDemand } from "../events";
import { HostStatuses } from "./host-status";
import { PoolResumeReads, type PoolResumeRead } from "./pool-resume";
import { createdSessions, readWhileJustCreated, type CreatedSessions } from "./created-session";
import { createDevicesApi, type DevicesApi } from "./devices";
import { createMessageID, createSessionID } from "../ids";
import { coalesced, nowMinute } from "../time";
import type { HostLink } from "../hosts/connection";
import { activeConnection, hostName, type ActiveConnection, type HostEntry } from "../hosts/registry";
import type { EventFrame, EventsTunnelState } from "../transport";
import {
  HOST_AVAILABILITY_MESSAGES,
  hostAvailability,
  hostRetryAction,
  resolveDaemonOutdatedCallout,
  type DaemonOutdatedCallout,
  type HostAvailability,
  type HostRetryAction,
} from "../model/host-availability";
import type {
  AgentAttachment,
  CatalogProject,
  FormAnswer,
  FsEntry,
  InboxDelivery,
  PermissionRule,
  SkillAttachment,
  FormInfo,
  InboxItem,
  MessageInfo,
  ModelRef,
  OpenCodeEvent,
  PermissionDecision,
  PermissionRequest,
  Project,
  PromptFile,
  SessionInfo,
  SessionStatus,
  StoredFileAttachment,
  MessageFile,
} from "../types";
import { isStoredMedia, readStoredMedia } from "../media";
import {
  applySessionEvent,
  eventSessionID,
  INFO_EVENTS,
  patchExternalSelection,
  REREAD_EVENTS,
} from "../model/reducer";
import { isAvailableModel, isModelVerificationFresh, resolveAvailableModel } from "../model/catalog";
import {
  ownedSideChats,
  canMarkSessionDone,
  nodeNeedsInput,
  nodeOwnBucket,
  sessionAnnotation,
  sessionDoneStay,
  sessionIsDone as isDone,
  sessionActivity,
  jobsSource,
  type ActivityState,
  type QuestionAudience,
  type SessionUsageLimit,
  type StatusBucket,
  type StatusSources,
} from "../model/status";
import { chooseProject, projectOptions, retainProjectIcons } from "../model/projects";
import {
  PROMPT_FILES_MAX_BYTES,
  attachmentId,
  directoryPromptFile,
  fileUri,
  folderFileLabel,
  mimeTypeForPath,
  preparePromptFiles,
  selectFolderFileBytes,
  type FolderFileSelection,
  type PreparedPromptFile,
  type PromptFileSource,
} from "../model/prompt-files";
import {
  directoryNameError,
  expandHomePath,
  folderSearch,
  homeFromTildeSearch,
  joinDirectoryPath,
} from "../model/add-project";
import { archivedSessions, sameFolderIdentity, type SessionNode, type SidebarFolderIdentity } from "../model/tree";
import {
  FORK_REPLY_UNAVAILABLE,
  ForkTranscriptError,
  buildForkTranscript,
  transcriptPromptFile,
  type TranscriptToolDescriber,
} from "../model/fork";
import { RewindIncompleteError, sessionIsRunning } from "../model/rewind";
import { isAutomationWake } from "../model/rows";
import { createMessagePageReader, type MessagePageRequest, type ReadMessagePage } from "../model/fork";
import { SIDE_CHAT_TITLE, parseSideChatArchived, readSideChats, type SideChatsState } from "../model/side-chat";
import {
  SessionBackgroundJobs,
  readLiveShellOutput,
  readShellDetails,
  readShellOutputPage,
  type JobInfo,
  type LiveShellOutput,
  type ShellDetails,
  type ShellOutputPage,
} from "./background-jobs";
import { SessionContextWindow } from "./session-context-window";
import { SessionTodos, todoScanSlot, type TodoScanSlot } from "./session-todos";
import type { Page } from "../api";
import { findProjectByID, foldWorktreeProjects, hasProjectID } from "../client/opencode/project-worktrees";
import { buildSessionNotification, sessionAssistantPreview, type SessionAttention } from "../notifications";
import type { PreloadEnvironment } from "../cache/preload";
import { ChatHolds } from "./chat-holds";
import { SavedCatalog, type SavedStores } from "./saved-catalog";
import type { SessionTimeline } from "./session-timeline";
import { FolderCatalog } from "./catalog-store";
import { COMMAND_CATALOG_EVENTS, CommandCatalog } from "./command-catalog";
import { createFilesApi, createGitApi, escapeExplorerPath, type FilesApi, type GitApi } from "./services";

export type HostPhase = "disconnected" | "syncing" | "ready" | "error";

/** The plugin's hidden projects (`projects.hidden.list` / `projects.hide`): ids and a revision. */
export interface HiddenProjectList {
  projectIDs: string[];
  rev: number;
}

/** The inspection `archive` commits: what `inspectArchive` showed, nothing added. */
export type ArchiveCheck = ArchiveInspection;

/** An optimistic Done mark: the intended stay and whether the host has accepted the write. */
interface PendingDone {
  stay: number;
  accepted: boolean;
  /** When the host accepted the write; a snapshot started after it may clear the overlay. */
  acceptedAt: number | null;
}

const PROJECTS_PLUGIN_DEADLINE_MS = 1500;
/** A reconnect with the last full read older than this reads everything again, this long after the stream resumed. */
export const FULL_READ_AGE_MS = 10 * 60_000;
export const FULL_READ_DELAY_MS = 2000;
/** How long sidebar rows wait for their folder's identity before showing anyway. */
export const FOLDER_HOLD_MS = 5000;
/**
 * How long a Side chat edit adopted on its owner (`adoptListedSideChat`) is held against older or key-less records of
 * that owner. After it the host's records replace the cache as they land, a missing key included.
 */
export const ANNOTATION_HOLD_MS = 30_000;

/**
 * A running job of any kind (`experimental.job.list { status: "running" }`): shell, Code Mode,
 * subagent launch or media, as OpenCode types it. OpenCode wakes its session when it ends.
 */
export type RunningJob = JobInfo;

interface FolderEntry {
  /** undefined: the read failed (not proof of anything). */
  identity: SidebarFolderIdentity | null | undefined;
}

/** Whether a record read again says what the held one does, but for what it cost so far and the moment the host wrote it. */
function saysTheSame(held: SessionInfo | undefined, read: SessionInfo): boolean {
  if (!held || Math.abs(held.time.updated - read.time.updated) > 1000) return false;
  const { cost, tokens, time } = read;
  return sameValue({ ...held, cost, tokens, time: { ...held.time, updated: time.updated } }, read);
}

/** The events that change a chat's pending permissions or questions. A run's end drops the permissions it asked for. */
const INPUT_EVENTS: ReadonlySet<string> = new Set([
  "permission.asked",
  "permission.replied",
  "form.created",
  "form.replied",
  "form.cancelled",
  "session.execution.succeeded",
  "session.execution.failed",
  "session.execution.interrupted",
  "session.deleted",
]);

interface InputMap<V> {
  (): ReadonlyMap<string, readonly V[]>;
  set(value: ReadonlyMap<string, readonly V[]>): void;
}

function emptyMap<K, V>(): ReadonlyMap<K, V> {
  return new Map();
}

/**
 * Whether a read can go to the host now (runtime/host-reads.ts `HostReadState`): `connecting`
 * waits and runs once the host is `online`; `offline` (or `error`) waits too, without Retry, as
 * an offline host comes back by itself.
 */
export type HostReadState = "online" | "connecting" | "offline";

/** `useHostReadState` for a host (tracked); a host that has gone reads `offline`. */
export function hostReadState(host: Pick<HostStore, "link"> | undefined | null): HostReadState {
  const status = host?.link.status();
  if (status === "online") return "online";
  return !host || status === "offline" || status === "error" ? "offline" : "connecting";
}

export class HostStore {
  readonly api: OpenCodeApi;
  readonly events: EventHub;
  private readonly poolResumes: PoolResumeReads;
  readonly files: FilesApi;
  /** Native VCS reads: branch labels (`git.info`) and the composer's +N −M pill (`git.diffStat`). */
  readonly git: GitApi;
  /** Settings → Host → Devices: the host's connected clients. */
  readonly devices: DevicesApi;

  private readonly sessionsSignal = signal<ReadonlyMap<string, SessionInfo>>(emptyMap());
  private readonly activeSignal = signal<ReadonlySet<string>>(new Set());
  private readonly permissionsSignal = signal<ReadonlyMap<string, readonly PermissionRequest[]>>(emptyMap());
  /** In-flight dropped-permission reconciles, one per session (`reconcilePermissions`). */
  private readonly permissionChecks = new Map<string, AbortController>();
  private readonly formsSignal = signal<ReadonlyMap<string, readonly FormInfo[]>>(emptyMap());
  /** Whether the app is in front (`setVisible`, from `core.setAppState`). */
  private readonly visibleSignal = signal(true);
  /** `connectionEpoch`: bumped each time the host comes online. */
  private readonly connectionEpochSignal = signal(0);
  private readonly projectsSignal = signal<readonly CatalogProject[]>([]);
  private readonly hiddenSignal = signal<readonly string[]>([]);
  /** Whether the hidden projects hold an answer (a read's or the replica's), not the empty start: only an answer is saved. */
  private readonly controlFolderSignal = signal<string | null>(null);
  private readonly marks = signal<(MarkVersion & { rows: ReadonlyMap<string, MarkRow> }) | null>(null);
  private readonly marksReady = signal(false);
  /** Optimistic Done marks shown at once until the marks state confirms them or the host refuses. */
  private readonly pendingDone = signal<ReadonlyMap<string, PendingDone>>(emptyMap());
  /** Sessions hidden by an archive the host has not committed yet: the tree drops them, the screen stays live until the commit. */
  private readonly optimisticArchives = signal<ReadonlySet<string>>(new Set());
  private marksRead: AbortController | null = null;
  private marksDuringRead: MarkEvent | null = null;
  private readonly phaseSignal = signal<HostPhase>("disconnected");
  private readonly errorSignal = signal<string | null>(null);
  private readonly archivedSignal = signal<readonly SessionInfo[] | undefined>(undefined);
  private readonly knownServerIdSignal = signal<string | null>(null);
  private readonly usageSignal = signal<ReadonlyMap<string, { boundary: string; value: SessionUsageLimit | null | undefined }>>(
    emptyMap(),
  );
  private readonly usageInflight = new Map<string, string>();
  /** Usage answers read but not yet published: one burst publishes once (see flushUsageLimits). */
  private readonly usagePending = new Map<string, { boundary: string; value: SessionUsageLimit | null | undefined }>();
  /** Every running job of the host (`experimental.job.list { status: "running" }`), null until read. */
  private readonly runningJobsSignal = signal<readonly RunningJob[] | null>(null);
  private runningJobsSeq = 0;
  private readonly foldersSignal = signal<ReadonlyMap<string, FolderEntry>>(emptyMap());
  private readonly folderInflight = new Set<string>();
  /** Folder answers read but not yet published: one burst publishes once (see flushFolders). */
  private readonly folderStaged = new Map<string, FolderEntry>();
  private readonly folderRequestedAt = new Map<string, number>();
  /** The sync sequence that last requested each folder, so refreshFolders skips a read already in flight. */
  private readonly folderRequestedFor = new Map<string, AbortController>();
  private readonly folderHoldTick = signal(0);
  private folderHoldTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly tunnelSignal = signal<EventsTunnelState | null>(null);
  private stopTunnel: (() => void) | null = null;
  /** The last failed snapshot read itself (its `code` decides "unavailable"). */
  private readonly syncErrorSignal = signal<unknown>(null);
  /** OpenCode-unavailable reads by session; only the failing timeline can clear its note. */
  private readonly unavailableSignal = signal<ReadonlyMap<string, unknown>>(emptyMap());

  /** Records (or clears) an OpenCode-unavailable read failure for `availability()` (tracked). */
  noteOpenCodeUnavailable(sessionID: string, error: unknown): void {
    const current = untracked(this.unavailableSignal);
    if (error === null ? !current.has(sessionID) : current.get(sessionID) === error) return;
    if (error !== null && this.chats.dropUnread(sessionID, error)) return;
    const next = new Map(current);
    if (error === null) next.delete(sessionID);
    else next.set(sessionID, error);
    this.unavailableSignal.set(next);
  }
  /** The last read of each part of the project catalog that failed (null once it reads). */
  /** Whether the projects and the control folder have answered, with data or an error (`foldersLoading`). */
  private readonly foldersAnsweredSignal = signal<{ projects: boolean; control: boolean }>({ projects: false, control: false });
  private readonly projectReadErrors = signal<{ projects: unknown; control: unknown; hidden: unknown }>({
    projects: null,
    control: null,
    hidden: null,
  });

  /** The open chats: the ones screens hold, and the ones kept for the next switch. */
  readonly chats = new ChatHolds(this, { sessions: this.sessionsSignal, active: this.activeSignal, unavailable: this.unavailableSignal });
  /**
   * A page of a session's messages as the app reads it (`readPage`): through the
   * session's budget, and from `sessions.message_index` when a single message is too large.
   */
  readonly readMessagePage: ReadMessagePage = createMessagePageReader(
    (request, signal) => this.listMessagePage(request, signal),
    this.chats.pageLimits,
    (input, signal) => this.api.messageIndex(input, signal),
  );
  private readonly catalogs = new Map<string, FolderCatalog>();
  private readonly commandCatalogs = new Map<string, CommandCatalog>();
  private readonly stops: (() => void)[] = [];
  /** The catalog snapshot read last started; aborted when a newer one, or another host identity, takes its place. */
  private syncReads = new AbortController();
  /**
   * What the catalog waits for: each read that is out, or failed, by what it reads. Only with none left, and a full
   * read done, is the catalog whole, and the events a reconnect replays make it current (`onFrame`).
   */
  private readonly openReads = new Map<string, Promise<unknown>>();
  /** When the last full read (`sync`) ended; null while one is out or was cut off. */
  private fullReadAt: number | null = null;
  private fullReadTimer: ReturnType<typeof setTimeout> | undefined;
  /** Per archive read that is out, the sessions changed since it was asked. */
  private readonly archiveReads = new Set<Set<string>>();
  /** Sessions events touched while the catalog snapshot read is in flight (null outside it): re-read as it lands. */
  private touched: Set<string> | null = null;
  /**
   * Owners whose cached annotation holds a Side chat edit the app adopted from the host's reply (`adoptListedSideChat`):
   * `rev` is the revision held, `until` the time the hold lapses. While held, every record that reaches the owner (a
   * catalog read, a re-read, an event, an upsert) with an older revision or no key leaves the cached annotation in place;
   * one at the held revision or newer replaces it. Dropped as it lapses, with the session, and with the host's cache.
   */
  private readonly annotationHolds = new Map<string, { rev: number; until: number }>();
  /** The events that changed a session's inputs (`INPUT_EVENTS`), counted: how many, and by session the latest one. */
  private inputEventCount = 0;
  private readonly inputEvents = new Map<string, number>();
  private refreshQueue = new Set<string>();
  /** The newest read of each record, and of the running chats, while it is out. */
  private readonly recordReads = new Map<string, Promise<unknown>>();
  private activeRead: Promise<unknown> | null = null;
  private refreshTimer: ReturnType<typeof setTimeout> | undefined;
  private projectsTimer: ReturnType<typeof setTimeout> | undefined;
  /** The newest projects read, and the newest one that was shown (`refreshProjects`). */
  private projectsReadGeneration = 0;
  private projectsPublished = 0;
  private disposed = false;
  /** Whether `session.active` has been read since the connection or its stream last changed. */
  private readonly activeReadSignal = signal(false);
  /**
   * Chats whose run the event stream said started or ended since `session.active` was last asked: for them the
   * stream is the authority, and an end's own `idle` record is on its way (`notRunning`). Not a signal: every
   * read that empties it also publishes a new active set.
   */
  private readonly reportedRuns = new Set<string>();
  /** The session IDs of creates that got no answer, by what was asked (`createSession`). */
  private readonly unanswered = new Map<string, string>();
  /** What this device keeps of the host for the next launch. */
  readonly saved: SavedCatalog;

  constructor(
    readonly id: string,
    readonly entry: Accessor<HostEntry>,
    readonly link: HostLink,
    stores: SavedStores = {},
  ) {
    this.saved = new SavedCatalog(
      this,
      {
        sessions: this.sessionsSignal,
        permissions: this.permissionsSignal,
        forms: this.formsSignal,
        projects: this.projectsSignal,
        hidden: this.hiddenSignal,
        controlFolder: this.controlFolderSignal,
        folders: this.foldersSignal,
        answered: this.foldersAnsweredSignal,
        readErrors: this.projectReadErrors,
      },
      stores,
    );
    this.api = new OpenCodeApi(link.transport);
    // Revalidated reads keep their answers with the kept values, so they follow the same person and clear rules.
    if (stores.kept) this.api.keepAnswers({ load: (name) => this.kept<KeptAnswer>(name), save: (name, answer) => this.keep(name, answer) });
    this.events = new EventHub(() => link.transport);
    this.poolResumes = new PoolResumeReads(this);
    this.statuses = new HostStatuses(this);
    this.files = createFilesApi(link.transport);
    this.git = createGitApi(this.api, this.events, link.transport);
    this.devices = createDevicesApi(link);
    this.stops.push(this.events.subscribe((frame) => this.onFrame(frame)));
    this.stops.push(link.onStatus((status) => this.onStatus(status)));
    // The preload looks again at every frame and status change (it coalesces them).
    this.stops.push(this.events.subscribe(() => this.chats.notifyPreload()));
    this.stops.push(link.onStatus(() => this.chats.notifyPreload()));
    this.events.start();
    void this.saved.load();
    if (link.status() === "online") this.onStatus("online");
  }

  /** The transport (live: the connection's facade; fixtures: the fake). */
  get transport() {
    return this.link.transport;
  }

  dispose() {
    this.saved.dispose();
    this.disposed = true;
    this.chats.dispose();
    this.annotationHolds.clear();
    for (const check of this.permissionChecks.values()) check.abort();
    this.permissionChecks.clear();
    clearTimeout(this.refreshTimer);
    clearTimeout(this.projectsTimer);
    clearTimeout(this.fullReadTimer);
    clearTimeout(this.folderHoldTimer);
    this.marksRead?.abort();
    this.syncReads.abort();
    this.stopTunnel?.();
    this.stopTunnel = null;
    for (const stop of this.stops.splice(0)) stop();
    for (const jobs of this.jobReads.values()) jobs.dispose();
    for (const todos of this.todoReads.values()) todos.dispose();
    for (const usage of this.windowReads.values()) usage.dispose();
    this.catalogs.clear();
    this.commandCatalogs.clear();
    this.poolResumes.dispose();
    this.events.stop();
  }

  // ---- reads (all tracked) ----

  readonly phase: Accessor<HostPhase> = () => this.phaseSignal();
  /** When the data shown was last known current, or null (tracked; `SavedCatalog.updatedAt`). */
  readonly updatedAt: Accessor<number | null> = () => this.saved.updatedAt();
  readonly error: Accessor<string | null> = () => this.errorSignal();
  readonly connected: Accessor<boolean> = () => this.link.status() === "online";
  /**
   * How many times the host has come online since this store was made (tracked): 0 before the first
   * connection, then one more on each. A new number means a new connection: the app was away from the
   * host, and anything written meanwhile is missing from what was read before. A route switch goes
   * offline and back, so it counts too.
   */
  readonly connectionEpoch: Accessor<number> = () => this.connectionEpochSignal();
  /**
   * Whether the app is in front (tracked; window visibility). A chat whose stream goes
   * down while the app is hidden reads again as a "resume", which earns its toast only when slow
   * (`SessionTimeline.syncState`).
   */
  readonly appVisible: Accessor<boolean> = () => this.visibleSignal();

  /** The app went behind or came to the front (`core.setAppState`, an `AppStateTarget` as the link is). */
  setVisible(visible: boolean): void {
    if (this.visibleSignal() !== visible) this.visibleSignal.set(visible);
    if (!visible) this.saved.appHidden();
    this.chats.notifyPreload();
  }

  // ---- open chats (chat-holds.ts) and what the device keeps (saved-catalog.ts), documented there ----

  openSession(sessionID: string): SessionTimeline {
    // Its agent, model and permission rules: a change made elsewhere is told to the clients that have the chat open.
    if (untracked(() => this.connected() && this.session(sessionID))) this.queueRefresh(sessionID);
    return this.chats.openSession(sessionID);
  }

  timeline(sessionID: string): SessionTimeline | undefined {
    return this.chats.timeline(sessionID);
  }

  startPreload(env?: PreloadEnvironment): void {
    this.chats.startPreload(env);
  }

  pullRoots(): void {
    this.chats.pullRoots();
  }

  showsAtOnce(sessionID: string): boolean {
    return this.chats.showsAtOnce(sessionID);
  }

  /** Deletes everything kept, for a removed host or a changed connection identity. */
  clearTails(): Promise<void> {
    this.chats.forgetWarmed();
    this.annotationHolds.clear();
    this.syncReads.abort();
    this.projectsPublished = ++this.projectsReadGeneration;
    this.archiveReads.clear();
    this.fullReadAt = null;
    return this.saved.clear();
  }

  setPerson(person: string): void {
    this.saved.setPerson(person);
  }

  onCacheDropped(listener: () => void): () => void {
    return this.saved.onCacheDropped(listener);
  }

  kept<Value>(name: string): Promise<Value | null> {
    return this.saved.kept(name);
  }

  keep(name: string, value: unknown): void {
    this.saved.keep(name, value);
  }

  /** Whether a read can go to the host now (tracked; `hostReadState`). */
  readonly readState: Accessor<HostReadState> = () => hostReadState(this);
  /** The host's daemon id: the connected daemon's, else the last one seen (tracked). */
  readonly serverId: Accessor<string | null> = () => this.link.serverInfo()?.serverId ?? this.knownServerIdSignal();

  /**
   * Whether this host is the daemon running on this machine (tracked): its serverId is the one
   * the local daemon reports (use-is-local-daemon.ts). The saved address does not decide it: a
   * remote entry that reaches this Mac's daemon is local, a localhost tunnel to another is not.
   */
  isLocal(): boolean {
    const own = this.serverId();
    const local = this.link.localServerId?.() ?? null;
    return !!local && own === local;
  }

  /**
   * Whether the host's sessions can be shown, and why not (sidebar/availability.ts): `version`
   * (OpenCode is older than supported), `refused` (the event subscription was refused),
   * `unavailable` (the daemon cannot reach OpenCode, or it is starting/stopped), `error` (the
   * session list could not be read), `loading`, `connecting`, `disconnected` or `ready` (tracked).
   */
  availability(): HostAvailability {
    const phase = this.phaseSignal();
    const failure = this.unavailableSignal().values().next();
    return hostAvailability({
      connectionStatus: this.link.status(),
      snapshot: !failure.done
        ? { phase: "error", error: failure.value }
        : { phase, ...(phase === "error" ? { error: this.syncErrorSignal() } : {}) },
      tunnel: this.tunnelSignal(),
    });
  }

  /** The host callout's text for the current availability, or null when it needs none (tracked). */
  availabilityMessage(): string | null {
    return HOST_AVAILABILITY_MESSAGES[this.availability()] ?? null;
  }

  /** What the callout's Retry does (`events` or `refresh`), or null when it offers none (tracked). */
  availabilityRetry(): HostRetryAction | null {
    return hostRetryAction(this.availability(), this.tunnelSignal());
  }

  /**
   * Sends the refused event subscription again (the app's `store.retryEvents()`, the tunnel's
   * `retryEvents`), whatever the refusal, a version mismatch included. True when a retry was sent or
   * one is already pending; false when the stream isn't refused, the host is away, or the transport
   * can't retry. The host callout's Retry goes
   * through `retryAvailability()`, which offers none for a version mismatch.
   */
  retryEvents(): boolean {
    return this.link.transport.retryEvents?.() ?? false;
  }

  /** The callout's Retry: re-sends a refused event subscription, or reads the sessions again. */
  async retryAvailability(): Promise<void> {
    const action = this.availabilityRetry();
    if (action === "events") this.retryEvents();
    // The store records a failed read itself; the click has nothing to add.
    else if (action === "refresh") await this.sync().catch(() => {});
  }

  /** The last "OpenCode version is not supported" message, or null (tracked; the app's `versionMismatch`). */
  versionMismatch(): string | null {
    return this.tunnelSignal()?.versionMismatch ?? null;
  }

  /**
   * A demand lease on this host's event stream (the app's `useHostDemandLease`; `events.lease`):
   * e.g. the automation form's `{ sessions: [creatorID] }` while it shows. Release it by calling it;
   * `state()` (tracked) reads `active`, `released` or `error` with the refusal.
   */
  lease(demand: LeaseDemand): DemandLease {
    return this.events.lease(demand);
  }

  /** The event stream's state as the daemon tunnel reports it (tracked; null when unknown). */
  eventsState(): EventsTunnelState | null {
    return this.tunnelSignal();
  }

  /**
   * The OpenCode event stream's status (tracked):
   * `live`, `upstream_down` (the daemon cannot reach OpenCode), `disconnected`, `failed` with the
   * refusal's `{code, message}`, or `idle` / `subscribing`. Null while the transport reports none
   * (no connection yet). `availability()` folds this into the host callout's states.
   */
  eventStatus(): EventsTunnelState["events"] | null {
    return this.tunnelSignal()?.events ?? null;
  }

  /**
   * The host's name for people (`hostName`): its label, else its daemon's hostname (live, else the one its pid
   * file names before the first connect), else its serverId.
   */
  name(): string {
    const entry = this.entry();
    return hostName(entry, this.link.serverInfo()?.hostname ?? entry.hostname);
  }

  /**
   * The connection this host is reached through while connected (tracked), null otherwise. The host
   * page's badge: `directTcp` its `display` address, the route carrying the session (a backup's
   * address while on one); a socket (`directSocket`, which this app doesn't use) reads "Local".
   */
  activeConnection(): ActiveConnection | null {
    return this.connected() ? activeConnection(this.entry(), this.link.activeRoute?.() ?? null) : null;
  }

  /** The daemon's version (tracked; null until it said hello). */
  daemonVersion(): string | null {
    return this.link.serverInfo()?.version ?? null;
  }

  /**
   * The "Daemon out of date" callout when this host's daemon is older than `appVersion` (both
   * semver), else null (tracked). The app shows it for the active host.
   */
  daemonOutdated(appVersion: string | null): DaemonOutdatedCallout | null {
    const serverId = this.serverId();
    if (!serverId) return null;
    return resolveDaemonOutdatedCallout({
      serverId,
      hostLabel: this.name(),
      appVersion,
      daemonVersion: this.daemonVersion(),
    });
  }

  private sortedSource: ReadonlyMap<string, SessionInfo> | null = null;
  private sorted: SessionInfo[] = [];
  /** Non-archived sessions of the host (plus ones archived since the last read), newest update first. */
  readonly sessions: Accessor<readonly SessionInfo[]> = () => {
    const map = this.sessionsSignal();
    if (map !== this.sortedSource) {
      this.sortedSource = map;
      this.sorted = [...map.values()].sort((a, b) => b.time.updated - a.time.updated);
    }
    return this.sorted;
  };

  session(id: string): SessionInfo | undefined {
    return this.sessionsSignal().get(id);
  }

  /** Moves when a usage event changes a record's cost and tokens in place. */
  private readonly usageRevision = signal(0);

  /** What a session has cost so far (tracked): `session(id).cost` alone misses the steps of a running turn. */
  sessionCost(id: string): number | undefined {
    this.usageRevision();
    return this.session(id)?.cost;
  }

  /** busy / retry / idle like the app (`nativeStatus`); undefined while disconnected or unknown. */
  sessionStatus(id: string): SessionStatus | undefined {
    if (!this.connected() || this.phaseSignal() === "disconnected") return undefined;
    const active = this.activeSignal().has(id);
    if (!active && !this.sessionsSignal().has(id)) return undefined;
    if (!active) return { type: "idle" };
    const retry = this.chats.retry(id);
    if (retry) return { type: "retry", attempt: retry.attempt, next: retry.at, message: retry.error.message };
    return { type: "busy" };
  }

  /**
   * Tracked: the host says, read on this connection, that it is not running the session, and nothing is going
   * to report how its last run ended.
   */
  notRunning(sessionID: string): boolean {
    return this.activeReadSignal() && this.sessionStatus(sessionID)?.type === "idle" && !this.reportedRuns.has(sessionID);
  }

  sessionPermissions(id: string): readonly PermissionRequest[] {
    return this.permissionsSignal().get(id) ?? EMPTY;
  }

  sessionForms(id: string): readonly FormInfo[] {
    return this.formsSignal().get(id) ?? EMPTY;
  }

  /** Folder-wide forms (MCP elicitation), each with its `location`. */
  globalForms(): readonly FormInfo[] {
    return this.formsSignal().get("global") ?? EMPTY;
  }

  /** Every pending permission of the host. */
  allPermissions(): PermissionRequest[] {
    return [...this.permissionsSignal().values()].flat();
  }

  doneSupported(): boolean {
    return this.marksReady();
  }

  pinsSupported(): boolean {
    return this.marks() !== null;
  }

  sessionPinnedAt(id: string): number | null {
    const session = this.session(id);
    if (!session || session.time.archived !== undefined) return null;
    return this.marks()?.rows.get(id)?.pinnedAt ?? null;
  }

  async movePin(sessionID: string, pinnedAt: number): Promise<void> {
    if (!this.pinsSupported()) throw new ApiError("This host does not support pins.", 400, "unsupported");
    await this.api.applyMark(sessionID, { op: "pin.move", pinnedAt });
  }

  async setPin(sessionID: string, pinned: boolean): Promise<void> {
    if (!this.pinsSupported()) throw new ApiError("This host does not support pins.", 400, "unsupported");
    await this.api.applyMark(sessionID, { op: "pin.set", pinned });
  }

  sessionIsDone(id: string): boolean {
    const session = this.session(id);
    if (!session) return false;
    const marks = this.marks();
    const pending = this.pendingDone().get(id);
    const markedStay = pending ? pending.stay : this.marksReady() ? (marks?.rows.get(id)?.doneStay ?? null) : undefined;
    if (markedStay === undefined) return false;
    // Both settled cases skip the minute clock so status rollups don't recompute every minute.
    if (markedStay === sessionDoneStay(session)) return true;
    return isDone(session, markedStay, nowMinute());
  }

  /** The inputs of the status model for one session. */
  statusSources(id: string): StatusSources {
    const usageLimit = this.sessionUsageLimit(id);
    return {
      connected: this.connected(),
      status: this.sessionStatus(id),
      permissions: this.sessionPermissions(id),
      forms: this.sessionForms(id),
      done: this.sessionIsDone(id),
      jobs: this.sessionJobsSource(id),
      usageLimited: !!usageLimit,
      usageLimit,
      questionAudience: this.questionAudience(id),
    };
  }

  /**
   * Who a session's answerable questions are for (tracked): `true` for a native child, whose
   * questions go to its parent agent, so it reads "Working" instead of "Needs You"; `false` for
   * a top-level session, which shows Needs You as soon as a question arrives; undefined while
   * the catalog doesn't hold the session (human input).
   * Native ancestry alone decides, as the plugin routes them: nothing is read.
   */
  questionAudience(id: string): QuestionAudience {
    const session = this.session(id);
    return session ? Boolean(session.parentID) : undefined;
  }

  /**
   * A failed session's pool usage limit (its last `idle` message's error), read on first use per
   * execution: null when there is none, undefined while unknown.
   */
  sessionUsageLimit(id: string): SessionUsageLimit | null | undefined {
    const session = this.session(id);
    if (session?.outcome !== "failed") return null;
    if (!this.connected()) return undefined;
    const boundary = JSON.stringify([session.outcome, session.time.busy ?? null, session.time.idle ?? null]);
    const entry = this.usageSignal().get(id);
    if (entry?.boundary === boundary) return entry.value;
    this.requestUsageLimit(id, boundary);
    return undefined;
  }

  /**
   * Every running job of the host (tracked; empty until read): shells, Code Mode, subagent launches
   * and media. Read again on `hoorse.background-shells.changed` and each connect.
   */
  runningJobs(): readonly RunningJob[] {
    return this.runningJobsSignal() ?? EMPTY;
  }

  private readonly runningJobsIndex = new WeakMap<readonly RunningJob[], ReadonlyMap<string, readonly RunningJob[]>>();

  private jobsBySession(jobs: readonly RunningJob[]): ReadonlyMap<string, readonly RunningJob[]> {
    let index = this.runningJobsIndex.get(jobs);
    if (!index) {
      const grouped = new Map<string, RunningJob[]>();
      for (const job of jobs) {
        const sessionID = job.sessionID;
        const list = grouped.get(sessionID);
        if (list) list.push(job);
        else grouped.set(sessionID, [job]);
      }
      index = grouped;
      this.runningJobsIndex.set(jobs, index);
    }
    return index;
  }

  /**
   * A session's running jobs of any kind (tracked).
   * A session that owns one still works: an idle one reads "Waiting", and its attention waits
   * (`settledActivities`). Shell commands alone stop doing that after their hold (`sessionJobsSource`).
   */
  sessionRunningJobs(id: string): readonly RunningJob[] {
    const jobs = this.runningJobsSignal();
    if (!jobs?.length) return EMPTY;
    return this.jobsBySession(jobs).get(id) ?? EMPTY;
  }

  /** `jobsSource` of a session's running jobs (tracked). */
  private sessionJobsSource(id: string): boolean | "commands" {
    const jobs = this.sessionRunningJobs(id);
    if (!jobs.length) return false;
    const session = this.session(id);
    // The hold runs from the last turn of the session or an ancestor, as the push measures its root's.
    let idle = session?.time.idle;
    for (let parent = session?.parentID, depth = 0; idle !== undefined && parent && depth < 16; depth++) {
      const above = this.session(parent);
      idle = Math.max(idle, above?.time.idle ?? 0);
      parent = above?.parentID;
    }
    const source = jobsSource(jobs, idle, Date.now());
    // Time alone ends a command's hold, so follow the minute clock while one is inside it.
    if (source === true && jobs.every((job) => job.kind === "shell")) nowMinute();
    return source;
  }

  readonly statuses: HostStatuses;

  /**
   * What a session's status reads besides the catalog (tracked), for `HostStatuses` to tell what a change touched:
   * `shared` by every session, `live` by the running ones and the jobs' owners. A signal that `statusSources`
   * starts to read belongs here too.
   */
  statusInputs() {
    const active = this.activeSignal();
    return {
      active,
      shared: [
        this.connected(),
        this.phaseSignal(),
        this.permissionsSignal(),
        this.formsSignal(),
        this.marks(),
        this.pendingDone(),
        this.runningJobsSignal(),
        this.usageSignal(),
        this.marksReady() && nowMinute(),
      ] as readonly unknown[],
      live: [
        ...[...active].flatMap((id) => [id, this.chats.retry(id)]),
        ...this.runningJobs().map((job) => this.sessionJobsSource(job.sessionID)),
      ] as readonly unknown[],
    };
  }

  /** `withDescendants` over this host's catalog (tracked). */
  descendants(roots: readonly SessionInfo[]): SessionInfo[] {
    return this.statuses.descendants(roots);
  }

  /**
   * "Fully done or needs you" for `sessions` (default: every unarchived session), in order
   * (`readSettledActivities`): a parent's attention reads `running` while it or a descendant still
   * works. Descendants outside `sessions` count only when listed: pass `descendants(…)` for a
   * folder, and read the first entries back. Tracked. The dock badge is `dockBadgeCount` of every
   * host's.
   */
  settledActivities(sessions?: readonly SessionInfo[]): (ActivityState | null)[] {
    return this.statuses.current().settled(sessions);
  }

  /** Whether a session or a catalog descendant of its still works (`subtreeWorkingSource`; tracked). */
  subtreeWorking(sessionID: string): boolean {
    return this.statuses.current().subtreeWorking(sessionID);
  }

  /**
   * The folder behind a session location (`location.get`, `api.folderLocation`; cached per directory):
   * undefined until answered (or when the read failed), null when the folder no longer exists.
   * Another spelling of a folder (a symlink, an alias) keeps its own `directory` and shares its project.
   */
  folderIdentity(directory: string): SidebarFolderIdentity | null | undefined {
    const entry = this.foldersSignal().get(directory);
    if (entry) return entry.identity;
    if (this.connected()) this.requestFolder(directory);
    return undefined;
  }

  /** Whether rows in `directory` wait for its identity (connected, unanswered, under 5 s). */
  folderPending(directory: string): boolean {
    if (!this.connected() || this.foldersSignal().has(directory)) return false;
    this.folderHoldTick();
    const at = this.folderRequestedAt.get(directory);
    if (at === undefined) {
      this.requestFolder(directory);
      return true;
    }
    return Date.now() - at < FOLDER_HOLD_MS;
  }

  /**
   * Whether "Mark as done" applies to the session itself. A tree row
   * also needs a quiet subtree: use `SidebarModel.canMarkDone(node)`. `nested` defaults to the
   * native parent being in the catalog.
   */
  canMarkDone(id: string, nested?: boolean): boolean {
    const session = this.session(id);
    return canMarkSessionDone({
      supported: this.doneSupported(),
      connected: this.connected(),
      session,
      done: this.sessionIsDone(id),
      status: this.sessionStatus(id),
      nested: nested ?? Boolean(session?.parentID && this.session(session.parentID)),
      permissions: this.sessionPermissions(id),
      forms: this.sessionForms(id),
    });
  }

  /**
   * Whether "Mark as read" applies (session-actions.ts `canMarkRead`): the session reads Ready to
   * review or Failed. `nested` defaults to the native parent being in the catalog.
   */
  canMarkRead(id: string, nested?: boolean): boolean {
    const activity = this.sessionOwnActivity(id, nested);
    return activity === "attention" || activity === "failed";
  }

  /**
   * Whether "Mark as unread" applies (session-actions.ts `canMarkUnread`): an idle session with no
   * activity of its own, shown as a root (a nested child's read state belongs to its parent).
   */
  canMarkUnread(id: string, nested?: boolean): boolean {
    const session = this.session(id);
    if (!session || !this.connected()) return false;
    const isNested = nested ?? Boolean(session.parentID && this.session(session.parentID));
    return !isNested && this.sessionStatus(id)?.type === "idle" && this.sessionOwnActivity(id, isNested) === null;
  }

  /** The app's `sessionActivity` for one session, as session-actions.ts reads it (no audience or limit). */
  private sessionOwnActivity(id: string, nested?: boolean) {
    const session = this.session(id);
    if (!session) return null;
    return sessionActivity({
      session,
      nested: nested ?? Boolean(session.parentID && this.session(session.parentID)),
      status: this.sessionStatus(id),
      permissions: this.sessionPermissions(id),
      forms: this.sessionForms(id),
    });
  }

  /** A session's own bucket (no rollup). `nested`: shown under its parent (defaults to having one). */
  sessionBucket(id: string, nested?: boolean): StatusBucket {
    const session = this.session(id);
    if (!session) return "unknown";
    return nodeOwnBucket(session, nested ?? Boolean(session.parentID), this.statusSources(id));
  }

  sessionNeedsInput(id: string): boolean {
    return nodeNeedsInput({
      permissions: this.sessionPermissions(id),
      forms: this.sessionForms(id),
      questionAudience: this.questionAudience(id),
    });
  }

  readonly projects: Accessor<readonly CatalogProject[]> = () => this.projectsSignal();
  readonly hiddenProjectIDs: Accessor<readonly string[]> = () => this.hiddenSignal();
  readonly controlFolder: Accessor<string | null> = () => this.controlFolderSignal();
  /**
   * The first read of the host's projects or its control folder is under way (tracked;
   * mirrors a query's `isLoading`): the host is connected and one of
   * them hasn't answered yet, with data or an error. Answers stay through a reconnect, as the
   * query cache keeps its data, so only a host's first reads load.
   */
  readonly foldersLoading: Accessor<boolean> = () => {
    const answered = this.foldersAnsweredSignal();
    return this.connected() && !(answered.projects && answered.control);
  };
  readonly archivedSessions: Accessor<readonly SessionInfo[] | undefined> = () => this.archivedSignal();

  // ---- timelines and catalogs ----

  /**
   * A Side chat's creation time, or undefined for any other session (tracked): the stream hides
   * the history it inherited from the fork.
   * It is a Side chat when `sideChats(owner)` lists it, the owner being the panel's scope session
   * or else the fork's parent. Without a scope, a session another session lists also counts (the
   * timeline doesn't know which panel shows it; a Side chat forked from a session other than its
   * panel's is listed by the panel's session).
   */
  sideChatCreatedAt(sessionID: string, scopeSessionID?: string): number | undefined {
    const info = this.session(sessionID);
    if (!info) return undefined;
    const owner = scopeSessionID ?? info.fork?.sessionID ?? sessionID;
    if (this.sideChats(owner).data?.sessionIDs.includes(sessionID)) return info.time.created;
    if (scopeSessionID !== undefined) return undefined;
    const other = this.sideChatOwners().get(sessionID);
    return other !== undefined && other !== owner && this.sideChats(other).data?.sessionIDs.includes(sessionID)
      ? info.time.created
      : undefined;
  }

  /**
   * A session's Side chats, tracked: its own annotation's `sideChats` and
   * `rev`; loading until the session is in the catalog; an error when its own annotation is invalid.
   */
  sideChats(sessionID: string): SideChatsState {
    const session = this.session(sessionID);
    const previous = this.sideChatReads.get(sessionID);
    if (previous && previous.session === session) return previous.state;
    const state = readSideChats(session, sessionID, previous?.state);
    this.sideChatReads.set(sessionID, { session, state });
    return state;
  }
  private readonly sideChatReads = new Map<string, { session: SessionInfo | undefined; state: SideChatsState }>();
  /** Side chat opens in progress or resumable, per scope key and parent. */
  private readonly sideChatAttempts = new Map<
    string,
    { fork: { id: string; title: string | undefined } | null; renamed: boolean; pending: Promise<string> | null }
  >();

  /**
   * Opens a Side chat (actions.ts `forkSideChat`): forks
   * `parentSessionID` (the scope's session by default), names the fork "Side chat" and lists it in
   * the scope session's annotation (`annotations.apply` `side-chat.open`). Resolves the fork's id;
   * showing it in the side panel is the caller's.
   *
   * `scope.key` names the panel scope (the app's `panelScopeKey`; the session's id by default).
   * Per scope key and parent, a call after a failed step resumes the acknowledged fork: it is read
   * again (`session.get`; an archived or missing fork is forked anew), a title someone else
   * changed is kept, and the annotation edit, idempotent, is sent again. Calls while one runs
   * share it.
   */
  openSideChat(scope: { sessionID: string; key?: string }, parentSessionID: string = scope.sessionID): Promise<string> {
    const key = JSON.stringify([scope.key ?? scope.sessionID, parentSessionID]);
    const attempts = this.sideChatAttempts;
    const previous = attempts.get(key);
    if (previous?.pending) return previous.pending;
    const attempt = previous ?? { fork: null, renamed: false, pending: null };
    attempts.set(key, attempt);
    const pending = (async () => {
      if (attempt.fork) {
        const info = await this.readAvailableFork(attempt.fork.id);
        if (!info) {
          attempt.fork = null;
          attempt.renamed = false;
        } else if (info.title !== attempt.fork.title) {
          // Preserve a completed title write or another client's rename.
          attempt.renamed = true;
        }
      }
      if (!attempt.fork) {
        const fork = await this.fork(parentSessionID);
        attempt.fork = { id: fork.id, title: fork.title };
      }
      const fork = attempt.fork;
      if (!attempt.renamed) {
        await this.rename(fork.id, SIDE_CHAT_TITLE);
        attempt.renamed = true;
      }
      // Membership edits are idempotent, including an unacknowledged successful response.
      const applied = await this.applyAnnotation(scope.sessionID, [{ op: "side-chat.open", sessionID: fork.id }]);
      // The caller opens the fork's tab as this resolves, and the tabs follow the owner's list: it must list the fork
      // by then, not once the queued re-read lands (a round trip later on a slow or remote host).
      this.adoptListedSideChat(scope.sessionID, fork.id, applied?.annotation);
      this.queueRefresh(scope.sessionID);
      return fork.id;
    })();
    attempt.pending = pending;
    void pending.then(
      () => attempts.delete(key),
      () => {
        attempt.pending = null;
        if (!attempt.fork) attempts.delete(key);
      },
    );
    return pending;
  }

  /**
   * The session with an ID someone supplied, such as one pasted into Command Center, or null when
   * the host has none (opencode/index.ts `findSession`). A miss is not evidence of a deletion: the ID
   * may belong to another host, or to a session created later. It forgets nothing and leaves every
   * lease alone. A deletion the host's event stream already reported stays final, and one that
   * arrives while the read is in flight outranks its answer.
   */
  async findSession(sessionID: string, signal?: AbortSignal): Promise<SessionInfo | null> {
    if (this.events.isSessionRemoved(sessionID)) return null;
    const info = await this.api.getSession(sessionID, signal).catch(nullIfNotFound);
    return this.events.isSessionRemoved(sessionID) ? null : info;
  }

  /** A fork Side chat's retry can reuse: null when it is archived or gone. */
  private async readAvailableFork(sessionID: string): Promise<SessionInfo | null> {
    const info = await this.api.getSession(sessionID).catch(nullIfNotFound);
    return info?.time.archived ? null : info;
  }

  /**
   * Closes a Side chat: archives it as `archiveBranch` does
   * (`confirm` sees the inspection; false when declined), fails with "Side chat was not archived"
   * unless the host's reply lists it, then drops it from the scope session's annotation
   * (`side-chat.close`). The scope's own session is no Side chat ("The parent session is not a
   * Side chat").
   */
  async closeSideChat(
    scopeSessionID: string,
    sessionID: string,
    confirm: (inspection: ArchiveCheck["inspection"]) => boolean | Promise<boolean>,
  ): Promise<boolean> {
    if (sessionID === scopeSessionID) throw new Error("The parent session is not a Side chat");
    const accepted = await this.runArchiveBranch(sessionID, confirm, (result) => {
      if (!parseSideChatArchived(result).sessionIDs.includes(sessionID)) throw new Error("Side chat was not archived");
    });
    if (!accepted) return false;
    await this.applyAnnotation(scopeSessionID, [{ op: "side-chat.close", sessionID }]);
    this.queueRefresh(scopeSessionID);
    return true;
  }

  /** The session whose Side chats list this one, if any (tracked). */
  sideChatOwner(sessionID: string): string | undefined {
    return this.sideChatOwners().get(sessionID);
  }

  /** Every session listed as a Side chat by its owner, keyed to that owner (per catalog). */
  private sideChatOwners(): ReadonlyMap<string, string> {
    const sessions = this.sessionsSignal();
    if (this.sideChatIndex?.sessions === sessions) return this.sideChatIndex.owners;
    const owners = new Map<string, string>();
    for (const session of sessions.values()) for (const id of ownedSideChats(session)) if (!owners.has(id)) owners.set(id, session.id);
    this.sideChatIndex = { sessions, owners };
    return owners;
  }
  private sideChatIndex: { sessions: ReadonlyMap<string, SessionInfo>; owners: ReadonlyMap<string, string> } | null = null;

  // ---- background work (round 12) ----

  private readonly jobReads = new Map<string, SessionBackgroundJobs>();
  private readonly todoReads = new Map<string, SessionTodos>();
  private readonly windowReads = new Map<string, SessionContextWindow>();
  private readonly todoSlots = new Map<string, TodoScanSlot>();
  private launchedIndex = new WeakMap<readonly JobInfo[], ReadonlySet<string>>();

  /**
   * A session's background jobs: shells, subagents, images, videos and scripts.
   * One shared read per session; retain it while it shows
   * (`retainWhileMounted(host.backgroundJobs(id))`), read `state()`.
   */
  backgroundJobs(sessionID: string): SessionBackgroundJobs {
    return perSession(this.jobReads, sessionID, () => new SessionBackgroundJobs(this, sessionID));
  }

  /**
   * The children a parent's running subagent jobs launched: a child counts as working while
   * its job runs. Tracked over `backgroundJobs(parentID)`, which the caller retains; empty
   * until it has read.
   */
  launchedSubagents(parentID: string): ReadonlySet<string> {
    const jobs = this.backgroundJobs(parentID).data();
    if (!jobs) return EMPTY_SET;
    let launched = this.launchedIndex.get(jobs);
    if (!launched) {
      launched = new Set(jobs.flatMap((job) => (job.kind === "subagent" && job.status === "running" ? [job.childSessionID] : [])));
      this.launchedIndex.set(jobs, launched);
    }
    return launched;
  }

  /** Stops a job (`experimental.job.cancel`); its output stays. `id` is the job's id (the stop token). */
  async cancelJob(id: string, signal?: AbortSignal): Promise<void> {
    await this.api.native("POST", `/api/experimental/job/${encodeURIComponent(id)}/cancel`, { ...(signal ? { signal } : {}) });
  }

  /** A session's folder for location-addressed reads: the catalog's, else `session.get`. */
  private async sessionDirectory(sessionID: string, signal?: AbortSignal): Promise<string> {
    const session = this.session(sessionID) ?? (await this.api.getSession(sessionID, signal));
    return session.location.directory;
  }

  /** A session's shell's details (`shell.get` at the session's folder). */
  async readShell(sessionID: string, shellID: string, signal?: AbortSignal): Promise<ShellDetails> {
    return readShellDetails(this.api, await this.sessionDirectory(sessionID, signal), shellID, signal);
  }

  /** One `shell.output` page of a session's shell from byte `cursor` (at the session's folder). */
  async readShellOutputPage(sessionID: string, shellID: string, cursor: number, signal?: AbortSignal): Promise<ShellOutputPage> {
    return readShellOutputPage(this.api, await this.sessionDirectory(sessionID, signal), shellID, cursor, signal);
  }

  /**
   * A running command's or background shell's output so far: the newest `LIVE_SHELL_OUTPUT_WINDOW`,
   * reading only what it printed after `previous`. Poll it every `LIVE_SHELL_OUTPUT_POLL_MS` while
   * the output shows (an expanded row, an open sheet, an open Background work disclosure), passing
   * the last result back.
   */
  async readLiveShellOutput(
    sessionID: string,
    shellID: string,
    previous?: LiveShellOutput,
    signal?: AbortSignal,
  ): Promise<LiveShellOutput> {
    const directory = await this.sessionDirectory(sessionID, signal);
    return readLiveShellOutput((cursor) => readShellOutputPage(this.api, directory, shellID, cursor, signal), previous);
  }

  /**
   * "Move to background" (`session.background`): the shells and Code Mode scripts the running turn waits
   * on keep running as background jobs and the turn goes on. The offer is `timeline.backgroundCommand()`.
   */
  async moveToBackground(sessionID: string, signal?: AbortSignal): Promise<void> {
    await this.api.native("POST", `/api/session/${sessionID}/background`, { ...(signal ? { signal } : {}) });
  }

  /**
   * A session's task list from its whole history: the last successful `todowrite`, scanned back
   * through every assistant page. Retain it while the tasks show; read `state()`. Finished scans
   * are kept across launches (`@hoorse:todo-scans`).
   */
  sessionTodos(sessionID: string): SessionTodos {
    return perSession(this.todoReads, sessionID, () => new SessionTodos(this, sessionID, todoScanSlot(this.todoSlots, this.id, sessionID)));
  }

  /**
   * A session's context window from OpenCode (the composer's meter): one shared read per session, kept while the app
   * runs; retain it while it shows (`retainWhileMounted(host.contextWindow(id))`), read `state()`.
   */
  contextWindow(sessionID: string): SessionContextWindow {
    return perSession(this.windowReads, sessionID, () => new SessionContextWindow(this, sessionID));
  }

  /** The page budget an open session learned (`messagePageLimit`); undefined before any refusal. */
  messagePageLimit(sessionID: string): number | undefined {
    return this.chats.pageLimits.get(sessionID);
  }

  private listMessagePage(request: MessagePageRequest, signal?: AbortSignal): Promise<Page<MessageInfo>> {
    return this.api.listMessages(
      request.sessionID,
      {
        ...(request.limit !== undefined ? { limit: request.limit } : {}),
        ...(request.order ? { order: request.order } : {}),
        ...(request.cursor ? { cursor: request.cursor } : {}),
        ...(request.type ? { type: request.type } : {}),
      },
      signal,
    );
  }

  /** The folders this host still knows: projects, their worktrees, sessions and the control folder. */
  activeCatalogFolders(): ReadonlySet<string> {
    const folders = new Set<string>();
    for (const project of this.projectsSignal()) {
      folders.add(project.canonical);
      for (const sandbox of project.sandboxes) folders.add(sandbox);
    }
    for (const session of this.sessionsSignal().values()) folders.add(session.location.directory);
    const control = this.controlFolderSignal();
    if (control) folders.add(control);
    return folders;
  }

  /** Agents/models/providers/default model of a folder (cached; loads on first use). */
  catalog(directory: string): FolderCatalog {
    let catalog = this.catalogs.get(directory);
    if (!catalog) {
      catalog = new FolderCatalog(this.api, directory);
      this.catalogs.set(directory, catalog);
      if (this.connected()) void catalog.refresh();
    }
    return catalog;
  }

  // ---- sync ----

  /**
   * Re-reads the catalog snapshot (sessions, busy set, pending inputs, projects, hidden, control folder). `quiet`: the
   * stream missed nothing, so what the screen shows stands until an answer differs.
   */
  async sync(quiet = false): Promise<void> {
    this.syncReads.abort();
    const reads = (this.syncReads = new AbortController());
    // Nothing but a read that answers settles the marks, which this does not read, and the usage limits, which a quiet
    // one does not ask for again.
    for (const what of [...this.openReads.keys()]) if (what !== "marks" && !(quiet && what.startsWith("usage:"))) this.openReads.delete(what);
    this.fullReadAt = null;
    clearTimeout(this.fullReadTimer);
    if (this.phaseSignal() !== "ready") this.phaseSignal.set("syncing");
    this.touched = new Set();
    const before = this.sessionsSignal();
    this.reportedRuns.clear();
    const api = this.api;
    const current = () => !reads.signal.aborted;
    // Each side read publishes as soon as it answers; none waits for another.
    const projectsRead = this.refreshProjects();
    const hiddenRead = this.refreshHiddenProjects(reads.signal).catch(() => {});
    const infoRead = this.refreshControlFolder(reads.signal).catch(() => {});
    // A loaded archive is read with the catalog (the app's store.refresh follows a read archive):
    // a session archived since the last read leaves the catalog and must appear in the archive.
    const archive = this.reloadArchive();
    const sessionsPromise = this.reading("sessions", api.listAllSessions());
    const activePromise = this.reading("active", api.activeSessions());
    this.activeRead = activePromise;
    activePromise.catch(() => {});
    try {
      const sessions = await sessionsPromise;
      if (!current()) return;
      // The session list names every folder and session the next wave needs: start the folder
      // identities and pending inputs now, before active, worktrees or the side reads answer.
      this.prefetchFolders(sessions);
      const activeIDs = activePromise.then((active) => Object.keys(active), () => []);
      void this.discoverPendingInputs(reads.signal, sessions, activeIDs);
      const active = await activePromise;
      if (!current()) return;
      // Publish the catalog without waiting on pending-input discovery or the ancillary reads.
      const touched = this.touched;
      this.touched = null;
      this.saved.synced = true;
      this.sweepAnnotationHolds();
      batch(() => {
        const held = this.sessionsSignal();
        const catalog = new Map(
          sessions.map((session) => {
            const shown = held.get(session.id);
            const read = this.preservingNewerAnnotation(session);
            // A row that stays as it is keeps its record, and with it all that was worked out from it. One an event
            // changed during the read waits for its own read below.
            return [session.id, shown && (touched?.has(session.id) || sameValue(shown, read)) ? shown : read];
          }),
        );
        // What an event added or removed during the read stands until its own read below. One this list is the first to
        // name shows as read.
        for (const id of touched ?? []) {
          const shown = held.get(id);
          if (shown) catalog.set(id, shown);
          else if (before.has(id)) catalog.delete(id);
        }
        // Keep just-created sessions through catalog reads that have not caught up yet.
        for (const info of this.created.recentRecords()) if (!catalog.has(info.id)) catalog.set(info.id, info);
        if (catalog.size !== held.size || [...catalog].some(([id, session]) => held.get(id) !== session)) this.sessionsSignal.set(catalog);
        this.setActive(active);
        this.activeReadSignal.set(true);
        this.errorSignal.set(null);
        this.syncErrorSignal.set(null);
        this.phaseSignal.set("ready");
      });
      if (touched?.size) {
        for (const id of touched) this.queueRefresh(id);
        void this.refreshActive();
      }

      await Promise.allSettled([projectsRead, hiddenRead, infoRead]);
      if (!current()) return;
      await archive;
      if (!current()) return;
      // A reset re-reads what the connection may have missed (the app's followConnection).
      if (!quiet) {
        // In this order: the rows ask for their limits again as the map empties.
        this.usageInflight.clear();
        this.usageSignal.set(emptyMap());
      }
      // A page kept for a chat the catalog no longer lists, or lists as changed since, is dropped; an
      // open chat still on its first read shows its page now that the catalog confirms it.
      this.saved.save();
      this.saved.tails?.prune(sessions).catch((failure: unknown) => console.warn("OpenCode stored chat pages could not be removed", failure));
      this.chats.seedKept();
      this.chats.notifyPreload();
      this.scheduleRunningJobs();
      this.refreshFolders();
      if (this.connected()) this.fullReadAt = Date.now();
    } catch (error) {
      if (!current()) return;
      this.touched = null;
      // The rows are as good as they were, and the next reconnect reads everything.
      if (quiet) return;
      batch(() => {
        this.errorSignal.set(errorMessage(error));
        this.syncErrorSignal.set(error);
        this.phaseSignal.set("error");
      });
    }
  }

  /** Keeps a catalog read among the open ones until it answers. A caller for whom an error is an answer passes it as one. */
  private reading<T>(what: string, read: Promise<T>): Promise<T> {
    this.openReads.set(what, read);
    read.then(
      () => {
        if (this.openReads.get(what) === read) this.openReads.delete(what);
      },
      () => {},
    );
    return read;
  }

  /** Reads the folder identity of every distinct session directory as soon as the session list answers. */
  private prefetchFolders(sessions: readonly SessionInfo[]) {
    const seen = new Set<string>();
    for (const session of sessions) {
      const directory = session.location?.directory;
      if (!directory || seen.has(directory)) continue;
      seen.add(directory);
      this.requestFolder(directory, this.foldersSignal().has(directory));
    }
  }

  markFoldersAnswered(...parts: ("projects" | "control")[]) {
    if (this.disposed) return;
    const current = this.foldersAnsweredSignal();
    if (parts.every((part) => current[part])) return;
    this.foldersAnsweredSignal.set({ ...current, ...Object.fromEntries(parts.map((part) => [part, true])) });
  }

  /**
   * Reads the projects into `projects()`. Reads overlap (a sync's, an event's, Retry's): an answer older than the one
   * shown is left out, and only the newest read's failure shows.
   */
  private async refreshProjects(): Promise<void> {
    const read = ++this.projectsReadGeneration;
    const publish = (projects: CatalogProject[] | null, error: unknown = null) => {
      if (this.disposed || read < (projects ? this.projectsPublished : this.projectsReadGeneration)) return;
      this.projectsPublished = read;
      batch(() => {
        if (projects) this.projectsSignal.set(projects);
        this.setProjectReadError("projects", error);
        this.markFoldersAnswered("projects");
      });
      if (projects) this.saved.save();
    };
    try {
      publish(await this.readProjects(publish));
    } catch (error) {
      publish(null, error ?? new Error("Couldn't read projects"));
    }
  }

  /**
   * projects.list (1.5 s deadline, then native /api/project), worktrees folded. The native fallback lacks
   * plugin-discovered icons and throwaway marks; when projects.list answers late, its rows go to `late`.
   */
  private async readProjects(late?: (projects: CatalogProject[]) => void): Promise<CatalogProject[]> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let metadata: Project[] = [];
    let pluginAnswer: Project[] | undefined;
    let pluginSettled = false;
    const plugin = this.reading("projects", this.api.listProjects()).then(
      (projects) => {
        metadata = projects;
        pluginAnswer = projects;
        pluginSettled = true;
        return projects;
      },
      (error) => {
        pluginSettled = true;
        throw error;
      },
    );
    const deadline = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), PROJECTS_PLUGIN_DEADLINE_MS);
    });
    let rows: Project[];
    let fallback = false;
    try {
      const answer = await Promise.race([plugin, deadline]);
      if (answer) rows = answer;
      else {
        fallback = true;
        rows = await this.api.listNativeProjects();
      }
    } catch {
      rows = await this.api.listNativeProjects();
    } finally {
      clearTimeout(timer);
    }
    const fold = (list: readonly Project[]) =>
      foldWorktreeProjects(
        list.map((row) => ({ ...row, sandboxes: row.sandboxes ?? [] })) as CatalogProject[],
        (projectID) => this.reading(`worktrees:${projectID}`, this.api.listWorktrees(projectID)),
        undefined,
        chooseProject,
      );
    const folded = await fold(rows);
    if (fallback) {
      if (pluginSettled) {
        if (pluginAnswer) return fold(pluginAnswer);
      } else {
        void plugin.then(fold).then((projects) => late?.(projects), () => {});
      }
    }
    return retainProjectIcons(folded, metadata);
  }

  /** The chats the host says are running. Of a run the stream reported since they were asked for, the stream is right. */
  private setActive(active: Record<string, unknown>) {
    const held = this.activeSignal();
    const next = new Set(Object.keys(active));
    for (const id of this.reportedRuns) {
      if (held.has(id)) next.add(id);
      else next.delete(id);
    }
    if (next.size !== held.size || [...next].some((id) => !held.has(id))) this.activeSignal.set(next);
  }

  private async refreshActive() {
    this.reportedRuns.clear();
    const read = this.reading("active", this.api.activeSessions());
    this.activeRead = read;
    try {
      const active = await read;
      // Asked for again since: this answer can be the older one.
      if (this.activeRead !== read) return;
      this.setActive(active);
      this.chats.notifyPreload();
    } catch {
      // The next event or reset corrects it.
    }
  }

  private scheduleProjects() {
    clearTimeout(this.projectsTimer);
    this.projectsTimer = setTimeout(() => {
      void this.refreshProjects();
    }, 200);
  }

  /** Re-reads one session soon (coalesced). */
  queueRefresh(id: string) {
    this.refreshQueue.add(id);
    if (this.refreshTimer !== undefined) return;
    this.refreshTimer = setTimeout(() => void this.flushRefresh(), 30);
  }

  private async flushRefresh() {
    this.refreshTimer = undefined;
    const ids = [...this.refreshQueue];
    this.refreshQueue.clear();
    const read = (id: string) =>
      this.readWhileCreated(id, () => this.api.getSession(id)).catch((error: unknown) => {
        if (isNotFound(error)) return null;
        throw error;
      });
    const reads = ids.map((id) => this.reading(`session:${id}`, read(id)));
    ids.forEach((id, index) => this.recordReads.set(id, reads[index]!));
    const results = await Promise.allSettled(reads);
    if (this.disposed) return;
    const upserts: SessionInfo[] = [];
    const removed: string[] = [];
    results.forEach((result, index) => {
      const id = ids[index]!;
      // Asked for again, or deleted, since: this answer can be the older one.
      if (this.recordReads.get(id) !== reads[index]) return;
      this.recordReads.delete(id);
      if (result.status === "rejected") return;
      if (result.value === null) removed.push(id);
      else if (result.value?.id) upserts.push(this.preservingNewerAnnotation(this.preservingPendingRevert(result.value)));
    });
    if (!upserts.length && !removed.length) return;
    const held = this.sessionsSignal();
    if (!removed.length && upserts.every((session) => saysTheSame(held.get(session.id), session))) {
      // An event that was patched in as it came: the host's own record is kept (a stored chat page is trusted only at
      // its exact `time.updated`), but only what shows a cost is told, so a run's start and end each rebuild the sidebar once.
      const order = this.sessions();
      for (const session of upserts) (held as Map<string, SessionInfo>).set(session.id, session);
      this.sortedSource = null;
      this.saved.stale = true;
      // Two rows updated within the same second may change places.
      if (this.sessions().some((session, index) => session.id !== order[index]!.id)) this.sessionsSignal.set(new Map(held));
      this.usageRevision.update((revision) => revision + 1);
      // The list can have been the first to say that a chat was unarchived; the archive, read before it, still has it.
      this.followArchive(held, upserts.flatMap((session) => (session.time.archived ? [] : session.id)));
    } else {
      const map = new Map(held);
      for (const session of upserts) map.set(session.id, session);
      for (const id of removed) map.delete(id);
      batch(() => {
        this.setCatalog(map, [...upserts.map((session) => session.id), ...removed]);
        if (removed.length) this.forgetSessions(removed);
      });
    }
    // A catalog entry read again after its event (a run's start moves `time.updated`): the preload and
    // the running chats a phone holds look again at the catalog.
    this.chats.notifyPreload();
  }

  private forgetSessions(ids: readonly string[]) {
    for (const id of ids) {
      this.recordReads.delete(id);
      this.annotationHolds.delete(id);
      this.createdSessionIDs.delete(id);
      this.sideChatReads.delete(id);
      // A session that is gone leaves no per-session reads behind (its next visit, if any, reads afresh).
      for (const reads of [this.jobReads, this.todoReads, this.windowReads] as Map<string, { dispose(): void }>[]) {
        const read = reads.get(id);
        reads.delete(id);
        read?.dispose();
      }
    }
    const drop = <V>(signalMap: { (): ReadonlyMap<string, V>; set(v: ReadonlyMap<string, V>): void }) => {
      const current = signalMap();
      if (!ids.some((id) => current.has(id))) return;
      const next = new Map(current);
      for (const id of ids) next.delete(id);
      signalMap.set(next);
    };
    drop(this.permissionsSignal);
    drop(this.formsSignal);
    drop(this.usageSignal);
    const active = this.activeSignal();
    if (ids.some((id) => active.has(id))) this.activeSignal.set(new Set([...active].filter((id) => !ids.includes(id))));
  }

  /** A change of the catalog after its sync, to the sessions `changed`. A loaded archive follows it. */
  private setCatalog(catalog: ReadonlyMap<string, SessionInfo>, changed: readonly string[]): void {
    const previous = untracked(this.sessionsSignal);
    batch(() => {
      this.sessionsSignal.set(catalog);
      this.followArchive(catalog, changed);
    });
    this.saved.noteCatalogChange(previous, catalog, changed);
  }

  /** Of the sessions `changed`, a loaded archive and one being read hold what the catalog says. */
  private followArchive(catalog: ReadonlyMap<string, SessionInfo>, changed: readonly string[]): void {
    for (const read of this.archiveReads) for (const id of changed) read.add(id);
    const archive = untracked(this.archivedSignal);
    const archived = changed.flatMap((id) => catalog.get(id) ?? []).filter((session) => session.time.archived);
    if (archive && (archived.length || archive.some((session) => changed.includes(session.id))))
      this.archivedSignal.set([...archived, ...archive.filter((session) => !changed.includes(session.id))]);
  }

  private patchSession(id: string, fn: (info: SessionInfo) => SessionInfo) {
    const current = this.sessionsSignal().get(id);
    if (!current) return;
    const next = fn(current);
    if (next === current) return;
    const map = new Map(this.sessionsSignal());
    map.set(id, next);
    this.setCatalog(map, [id]);
  }

  /** Clears a committed revert's stage on the catalog record (the timeline's re-read landing calls this, in its own batch). */
  clearStagedRevert(sessionID: string) {
    this.patchSession(sessionID, (info) => (info.revert ? { ...info, revert: undefined } : info));
  }

  /**
   * A record read landing while a live timeline's committed-revert re-read is still in flight
   * keeps the staged revert: the stage clears only with that landing (same update), never by
   * an unrelated session read that happens to land first.
   */
  private preservingPendingRevert(session: SessionInfo): SessionInfo {
    if (session.revert) return session;
    const current = this.sessionsSignal().get(session.id);
    if (!current?.revert) return session;
    return this.timeline(session.id)?.revertLandingPending() ? { ...session, revert: current.revert } : session;
  }

  /**
   * Discovers pending inputs independently of sync. It never overwrites a newer event or read: a chat whose inputs
   * changed while they were read is read `again`, as an event names only the one it changed.
   */
  private async discoverPendingInputs(signal: AbortSignal, sessions: readonly SessionInfo[], active: readonly string[] | Promise<readonly string[]>, again = false) {
    const asked = new Set(sessions.map((session) => session.id));
    const at = this.inputsAsked();
    const permissionsAtRead = this.permissionsSignal();
    const formsAtRead = this.formsSignal();
    try {
      const pending = await this.reading(
        "inputs",
        this.api.pendingInputs(sessions.map((session) => ({ id: session.id, location: { directory: session.location.directory } }))),
      ).catch(() => null);
      if (signal.aborted) return;
      if (!pending) {
        // Native per-session reads back up discovery for active sessions with no open timeline.
        const activeIDs = await active;
        if (!signal.aborted) await Promise.all(activeIDs.filter((id) => !this.chats.open.has(id)).map((id) => this.refreshInputs(id, signal)));
        return;
      }
      const skipped = new Set<string>();
      const apply = <V,>(target: InputMap<V>, atRead: ReadonlyMap<string, readonly V[]>, next: ReadonlyMap<string, readonly V[]>) => {
        const live = target();
        for (const id of again ? asked : new Set([...atRead.keys(), ...next.keys()])) {
          // A per-session native read can publish while discovery is in flight without a
          // discovery event. Keep that list over the older bulk answer, even without an event.
          if (!this.inputsChanged(id, at) && live.get(id) === atRead.get(id)) this.setList(target, id, next.get(id) ?? []);
          else skipped.add(id);
        }
      };
      batch(() => {
        apply(this.permissionsSignal, permissionsAtRead, groupBySession(pending.permissions ?? []));
        apply(this.formsSignal, formsAtRead, groupBySession(pending.forms ?? []));
      });
      this.saved.inputsRead();
      const left = sessions.filter((session) => skipped.has(session.id));
      if (left.length) await this.discoverPendingInputs(signal, left, active, true);
    } catch (error) {
      console.warn("OpenCode pending input refresh failed", error);
    }
  }

  /** Taken before a session's inputs are asked for, for `setSessionInputs`. */
  inputsAsked(): number {
    return this.inputEventCount;
  }

  /** Whether an event changed a session's inputs after they were asked for: the answer can be from before it. */
  private inputsChanged(id: string, asked: number): boolean {
    return (this.inputEvents.get(id) ?? 0) > asked;
  }

  /** One session's permissions and forms, from OpenCode itself. */
  private async refreshInputs(id: string, signal?: AbortSignal) {
    const asked = this.inputsAsked();
    const [permissions, forms] = await Promise.all([
      this.reading(`permissions:${id}`, this.api.listPermissions(id, signal)).catch(() => null),
      this.reading(`forms:${id}`, this.api.listForms(id, signal)).catch(() => null),
    ]);
    if (!signal?.aborted && !this.disposed) this.setSessionInputs(id, permissions, forms, asked);
  }

  /** Puts a session record in the catalog (after create/refresh). */
  upsertSession(session: SessionInfo) {
    const map = new Map(this.sessionsSignal());
    map.set(session.id, this.preservingNewerAnnotation(this.preservingPendingRevert(session)));
    this.setCatalog(map, [session.id]);
    this.chats.notifyPreload();
  }

  /**
   * Settles permission requests OpenCode dropped without `permission.replied` when the execution
   * that asked ended: read what OpenCode still lists for the session
   * and remove the held ones it no longer lists. A request asked after the read began is not
   * among the held ids, so it stays. A failed read leaves the held list; the next sync settles it.
   */
  private reconcilePermissions(id: string | undefined) {
    if (!id || this.disposed) return;
    const held = this.sessionPermissions(id).map((request) => request.id);
    if (!held.length) return;
    this.permissionChecks.get(id)?.abort();
    const controller = new AbortController();
    this.permissionChecks.set(id, controller);
    void (async () => {
      try {
        const listed = await this.reading(`permissions:${id}`, this.api.listPermissions(id, controller.signal));
        if (controller.signal.aborted || this.disposed) return;
        const live = new Set(listed.map((request) => request.id));
        const current = this.sessionPermissions(id);
        const dropped = new Set(
          held.filter((requestID) => !live.has(requestID) && current.some((request) => request.id === requestID)),
        );
        if (dropped.size) this.setList(this.permissionsSignal, id, current.filter((request) => !dropped.has(request.id)));
      } catch {
        // The check failed: the held list stays until the next execution end or sync.
      } finally {
        if (this.permissionChecks.get(id) === controller) this.permissionChecks.delete(id);
      }
    })();
  }

  /** Stores what a per-session read returned for its permissions/forms (null: keep), or reads again what changed since it was `asked`. */
  setSessionInputs(id: string, permissions: readonly PermissionRequest[] | null, forms: readonly FormInfo[] | null, asked = this.inputsAsked()) {
    if (this.inputsChanged(id, asked)) return void this.refreshInputs(id);
    batch(() => {
      if (permissions) this.setList(this.permissionsSignal, id, permissions);
      if (forms) this.setList(this.formsSignal, id, forms);
    });
  }

  private setList<V>(
    target: InputMap<V>,
    id: string,
    list: readonly V[],
  ) {
    const current = target();
    const previous = current.get(id) ?? EMPTY;
    if (previous.length === 0 && list.length === 0) return;
    const seed = this.saved.seededInputs(id);
    const seeded = previous === seed?.permissions || previous === seed?.forms;
    // A live read can confirm a seeded card without changing its contents.
    if (previous === list || (!seeded && JSON.stringify(previous) === JSON.stringify(list))) return;
    const next = new Map(current);
    if (list.length) next.set(id, list);
    else next.delete(id);
    target.set(next);
    this.saved.save();
  }

  /**
   * Reads the marks. After a gap in the stream a read already out starts over (`restart`): it can be older than the gap.
   * A `quiet` one follows no gap, so the marks stand when it fails.
   */
  private async refreshMarks(restart = false, quiet = false) {
    if (!this.connected() || (this.marksRead && !restart)) return;
    this.marksRead?.abort();
    const controller = new AbortController();
    this.marksRead = controller;
    try {
      for (;;) {
        this.marksDuringRead = null;
        const startedAt = Date.now();
        const snapshot = await this.reading("marks", this.api.marksSnapshot(controller.signal));
        if (controller.signal.aborted) return;
        const pending = this.marksDuringRead as MarkEvent | null;
        // If discovery outran the snapshot, read again rather than publishing stale order.
        if (pending && (pending.epoch !== snapshot.epoch || pending.revision > snapshot.revision)) continue;
        batch(() => {
          const rows = new Map(snapshot.rows.map((row) => [row.sessionID, row]));
          const held = this.marks();
          const read = { epoch: snapshot.epoch, revision: snapshot.revision, rows };
          if (!held || !sameValue({ ...held, rows: [...held.rows.values()] }, { ...read, rows: snapshot.rows })) this.marks.set(read);
          this.marksReady.set(true);
          this.settlePendingDone({ rows }, { snapshotStartedAt: startedAt });
        });
        return;
      }
    } catch {
      // The native catalog is independent. Keep the last marks visible through a refused read.
      if (controller.signal.aborted) return;
      if (!quiet) return void this.marksReady.set(false);
      // The change that came meanwhile waited for the answer.
      const missed = this.marksDuringRead as MarkEvent | null;
      this.marksRead = null;
      if (missed) this.applyMarkEvent(missed);
    } finally {
      if (this.marksRead === controller) this.marksRead = null;
    }
  }

  private applyMarkEvent(event: MarkEvent) {
    if (this.marksRead) {
      this.marksDuringRead = event;
      return;
    }
    const current = this.marks();
    if (current?.epoch === event.epoch && event.revision <= current.revision) return;
    if (!current || current.epoch !== event.epoch || event.revision !== current.revision + 1 || !this.marksReady()) {
      void this.refreshMarks();
      return;
    }
    const { sessionID, pinnedAt, doneStay } = event.change;
    const rows = new Map(current.rows);
    if (pinnedAt === null && doneStay === null) rows.delete(sessionID);
    else rows.set(sessionID, event.change);
    batch(() => {
      this.marks.set({ epoch: event.epoch, revision: event.revision, rows });
      this.settlePendingDone({ rows }, { eventSessionID: sessionID });
    });
  }

  private settlePendingDone(
    state: { rows: ReadonlyMap<string, MarkRow> },
    source: { eventSessionID: string } | { snapshotStartedAt: number },
  ) {
    const pending = this.pendingDone();
    if (pending.size === 0) return;
    const next = new Map(pending);
    let changed = false;
    for (const [sessionID, entry] of pending) {
      const markedStay = state.rows.get(sessionID)?.doneStay ?? null;
      if (markedStay === entry.stay) {
        next.delete(sessionID);
        changed = true;
        continue;
      }
      if (!entry.accepted) continue;
      // A snapshot started after the accepted write, or a later event about this session, is authoritative.
      if ("eventSessionID" in source) {
        if (source.eventSessionID !== sessionID) continue;
      } else if (entry.acceptedAt === null || source.snapshotStartedAt < entry.acceptedAt) {
        continue;
      }
      next.delete(sessionID);
      changed = true;
    }
    if (changed) this.pendingDone.set(next);
  }

  private clearPendingDone(sessionID: string) {
    if (!this.pendingDone().has(sessionID)) return;
    this.pendingDone.update((map) => {
      const next = new Map(map);
      next.delete(sessionID);
      return next;
    });
  }

  private onStatus(status: string) {
    if (this.disposed) return;
    this.activeReadSignal.set(false);
    if (status === "online") {
      this.api.resetUnsupportedMethods();
      this.connectionEpochSignal.update((epoch) => epoch + 1);
      const serverId = this.link.serverInfo()?.serverId;
      if (serverId && serverId !== this.knownServerIdSignal()) this.knownServerIdSignal.set(serverId);
      // The stream's first `reset` or `resumed` re-reads these (onFrame), and starts them over if they
      // were already in flight, so the stream goes first and they are read once.
      if (this.streamAnswersNext()) {
        if (this.phaseSignal() !== "ready") this.phaseSignal.set("syncing");
        this.snapshotsHeld = true;
      } else this.readSnapshots();
      const activeFolders = this.activeCatalogFolders();
      for (const [dir, catalog] of this.catalogs) if (activeFolders.has(dir)) void catalog.refresh();
      if (!this.stopTunnel && this.link.transport.onEventsState)
        this.stopTunnel = this.link.transport.onEventsState((state) => {
          if (!this.disposed) this.tunnelSignal.set(state);
          // A stream that will not answer leaves no frame to wait for.
          const status = state?.events.status;
          if (this.snapshotsHeld && (status === "failed" || status === "upstream_down")) this.readSnapshots();
        });
    } else if (status === "offline" || status === "error") {
      this.snapshotsHeld = false;
      clearTimeout(this.fullReadTimer);
      this.marksRead?.abort();
      this.marksRead = null;
      // Statuses read "unknown" until the next snapshot; data is kept for display.
      if (this.phaseSignal() === "syncing") this.phaseSignal.set("disconnected");
      this.saved.hostLeft();
    }
  }

  /** The snapshot reads the connection came online with are waiting for the stream's first frame (see onStatus). */
  private snapshotsHeld = false;

  /** The catalog snapshot, the marks and, for watched folders, their commands and skills (a reset reads all of them again). */
  private readSnapshots() {
    this.snapshotsHeld = false;
    this.activeReadSignal.set(false);
    this.readEverything();
    // watchFolder: a restart of the folder's coverage reads its commands and skills again.
    this.refreshCommandCatalogs();
  }

  private readEverything() {
    void this.sync();
    void this.refreshMarks(true);
  }

  /**
   * The daemon is about to replay every event the connection missed over a catalog that was whole when it dropped:
   * only what has no event of its own is read again, and the commands whose read was cut off. What a replay or this
   * list still misses lives until the next full read, so one that is due follows once the replayed events are in.
   */
  private resumeSnapshots(fullReadAt: number) {
    this.snapshotsHeld = false;
    this.activeReadSignal.set(true);
    for (const catalog of this.commandCatalogs.values()) if (catalog.stale && catalog.holds > 0) void catalog.refresh();
    if (Date.now() - fullReadAt > FULL_READ_AGE_MS) {
      this.fullReadTimer = setTimeout(() => {
        void this.sync(true);
        void this.refreshMarks(false, true);
        this.refreshCommandCatalogs();
      }, FULL_READ_DELAY_MS);
      return;
    }
    this.refreshHiddenProjects().catch(() => {});
    this.refreshControlFolder().catch(() => {});
    // A folder removed from the disk, or back on it, has no event.
    for (const directory of this.foldersSignal().keys()) this.requestFolder(directory, true);
  }

  /**
   * Whether the event stream has yet to say `reset` or `resumed` for this connection: its subscription is
   * not live, and has not failed or lost OpenCode. A transport that cannot say (no `eventsState`) reads at once.
   */
  private streamAnswersNext(): boolean {
    const status = this.link.transport.eventsState?.()?.events.status;
    return status === "idle" || status === "subscribing" || status === "disconnected";
  }

  private onFrame(frame: EventFrame) {
    if (this.disposed) return;
    if (frame.type === "event") this.handleEvent(frame.event);
    else if (frame.type === "reset" && this.connected()) this.readSnapshots();
    else if (frame.type === "resumed" && this.snapshotsHeld) {
      const { fullReadAt } = this;
      if (fullReadAt !== null && !this.openReads.size && !frame.added?.discovery) this.resumeSnapshots(fullReadAt);
      else this.readSnapshots();
    } else if (frame.type === "resumed" && frame.added?.discovery) this.readEverything();
  }

  /** Applies one catalog-level (discovery tier) event. Exported for tests and fixtures. */
  handleEvent(event: OpenCodeEvent) {
    const data = (event.data ?? {}) as Record<string, any>;
    const id = eventSessionID(event);
    if (id && this.touched) this.touched.add(id);
    const type = event.type;
    if (id && INPUT_EVENTS.has(type)) this.inputEvents.set(id, ++this.inputEventCount);
    if (id && (type === "session.model.selected" || type === "session.agent.selected"))
      this.patchSession(id, (info) => patchExternalSelection(info, type, data));
    else if (id && INFO_EVENTS.has(type))
      this.patchSession(id, (info) => this.preservingNewerAnnotation(applySessionEvent({ messages: [], pending: [], info }, event, id).info ?? info));
    // A committed revert with a live timeline clears the stage when that timeline's re-read
    // lands (same update as its messages); a cached session with no timeline re-reads here.
    // A record being read is read again too: the answer can be from before this event. So is a chat archived between
    // the reads of the archive and of the rest, which neither list has.
    const unlisted = type === "session.archived" && id && !this.session(id);
    const reread = REREAD_EVENTS.has(type) || unlisted || (INFO_EVENTS.has(type) && this.recordReads.has(id!));
    if (id && reread && !(type === "session.revert.committed" && this.timeline(id))) this.queueRefresh(id);
    if (COMMAND_CATALOG_EVENTS.has(type)) this.refreshCommandCatalogs(event.location?.directory);
    switch (type) {
      case "session.deleted": {
        if (!id) return;
        this.created.remove(id);
        this.chats.dropResident(id);
        this.saved.tails?.drop([id]).catch((failure: unknown) => console.warn("OpenCode stored chat pages could not be removed", failure));
        const map = new Map(this.sessionsSignal());
        map.delete(id);
        this.setCatalog(map, [id]);
        this.forgetSessions([id]);
        return;
      }
      case "session.usage.updated": {
        const info = id && this.session(id);
        if (!info) return;
        // In place: a new record at every step would rebuild the sidebar for numbers it does not show.
        Object.assign(info, { cost: data.cost, tokens: data.tokens });
        this.saved.stale = true;
        this.usageRevision.update((revision) => revision + 1);
        return;
      }
      case "session.execution.started":
        if (id) this.reportedRuns.add(id);
        this.forgetUsageLimit(id);
        // The run's start is patched in with the busy flag, in one update: the sidebar sorts its row by
        // `time.busy` and groups it by the flag, and the re-read below lands a frame later (it moved the row twice).
        // An event without a time, or an older one (a replay), leaves the record to the re-read.
        batch(() => {
          const at = event.created;
          if (id && at !== undefined)
            this.patchSession(id, (info) => (at < (info.time.busy ?? 0) ? info : { ...info, time: { ...info.time, busy: at, updated: Math.max(at, info.time.updated) } }));
          if (id && !this.activeSignal().has(id)) this.activeSignal.set(new Set([...this.activeSignal(), id]));
        });
        return;
      case "session.execution.succeeded":
      case "session.execution.failed":
      case "session.execution.interrupted":
        // Before the batch below shows the run as over. A shutdown cuts a run and writes no record.
        if (id && type === "session.execution.interrupted" && data.reason === "shutdown") this.reportedRuns.delete(id);
        else if (id) this.reportedRuns.add(id);
        this.forgetUsageLimit(id);
        // Likewise its end: `time.idle` and the outcome (which make a row unread or failed) land with the flag.
        batch(() => {
          const at = event.created;
          const outcome = type === "session.execution.succeeded" ? "succeeded" : type === "session.execution.failed" ? "failed" : "interrupted";
          if (id && at !== undefined && !(type === "session.execution.interrupted" && data.reason === "shutdown"))
            this.patchSession(id, (info) => (at < (info.time.idle ?? 0) ? info : { ...info, outcome, time: { ...info.time, idle: at, updated: Math.max(at, info.time.updated) } }));
          if (id && this.activeSignal().has(id)) {
            const next = new Set(this.activeSignal());
            next.delete(id);
            this.activeSignal.set(next);
          }
        });
        this.reconcilePermissions(id);
        return;
      case "permission.asked": {
        const request = data as PermissionRequest;
        const list = this.sessionPermissions(request.sessionID);
        if (list.some((entry) => entry.id === request.id)) return;
        this.setList(this.permissionsSignal, request.sessionID, [...list, request]);
        return;
      }
      case "permission.replied":
        this.dropInput(this.permissionsSignal, data.sessionID, data.requestID);
        return;
      case "form.created": {
        // The guard stays: `data` is unvalidated, and a malformed event must not throw in the subscriber.
        const form = data.form as FormInfo | undefined;
        if (!form) return;
        const withLocation = form.sessionID === "global" && event.location ? { ...form, location: event.location } : form;
        const list = this.sessionForms(form.sessionID);
        if (list.some((entry) => entry.id === form.id)) return;
        this.setList(this.formsSignal, form.sessionID, [...list, withLocation]);
        return;
      }
      case "form.replied":
      case "form.cancelled": {
        // Both 2.5.1 events carry a required top-level id and sessionID; no older shape is read.
        const { sessionID, id } = data as FormReplied["data"] | FormCancelled["data"];
        this.dropInput(this.formsSignal, sessionID, id);
        return;
      }
      case "project.updated":
      case "worktree.updated":
      case "worktree.resolved":
        this.scheduleProjects();
        return;
      case "rpc.opencode-improved.marks.changed":
        this.applyMarkEvent(data as unknown as MarkEvent);
        return;
      case "hoorse.background-shells.changed":
        this.scheduleRunningJobs();
        return;
      case "agent.updated":
      case "model.updated":
      case "provider.updated":
      case "credential.updated":
      case "credential.switched":
      case "models-dev.refreshed": {
        const directory = event.location?.directory;
        const activeFolders = this.activeCatalogFolders();
        for (const [dir, catalog] of this.catalogs)
          if (activeFolders.has(dir) && (!directory || dir === directory)) void catalog.refresh();
        return;
      }
    }
  }

  // ---- usage limits, running jobs, folder identities ----

  private forgetUsageLimit(id: string | undefined) {
    if (!id || !this.usageSignal().has(id)) return;
    const map = new Map(this.usageSignal());
    map.delete(id);
    this.usageSignal.set(map);
  }

  /** Reads a failed session's last `idle` message for its usage limit (once per execution). */
  private requestUsageLimit(id: string, boundary: string) {
    if (this.usageInflight.get(id) === boundary) return;
    this.usageInflight.set(id, boundary);
    queueMicrotask(async () => {
      let value: SessionUsageLimit | null | undefined;
      try {
        const page = await this.reading(`usage:${id}`, this.api.listMessages(id, { type: "idle", order: "desc", limit: 1 }));
        const idle = page?.data?.[0] as { type?: string; outcome?: string; error?: unknown; time?: { created?: number } } | undefined;
        if (idle?.type !== "idle" || idle.outcome !== "failed") value = null;
        else {
          const limit = poolUsageLimitFromError(idle.error);
          if (!limit) value = null;
          // A pool that names its reset time (another Mac's) gives it; a countdown counts from the idle record.
          else value = { retryAt: poolUsageLimitRetryAt(limit, idle.time?.created) };
        }
      } catch {
        value = undefined;
      }
      if (this.disposed || this.usageInflight.get(id) !== boundary) return;
      this.usagePending.set(id, { boundary, value });
      this.flushUsageLimits();
    });
  }

  /**
   * Publishes one burst of usage answers with a single map clone and set, still in the microtask
   * turn the first answer read in (never a timer: badges appear no later than before). An answer
   * whose read a reset has since cleared from `usageInflight` is dropped, never resurrected; a
   * replaced boundary keeps its newer read in flight.
   */
  private readonly flushUsageLimits = coalesced(() => {
    if (this.disposed || !this.usagePending.size) {
      this.usagePending.clear();
      return;
    }
    const map = new Map(this.usageSignal());
    let changed = false;
    for (const [id, entry] of this.usagePending) {
      if (this.usageInflight.get(id) !== entry.boundary) continue;
      this.usageInflight.delete(id);
      map.set(id, entry);
      changed = true;
    }
    this.usagePending.clear();
    if (changed) this.usageSignal.set(map);
  });

  /** Re-reads the running jobs after the current frame (one read per burst). */
  private readonly scheduleRunningJobs = coalesced(() => void this.readRunningJobs());

  private async readRunningJobs() {
    if (this.disposed) return;
    // Away before they were asked for: the next connection reads them with everything else.
    if (!this.connected()) {
      this.fullReadAt = null;
      return;
    }
    const seq = ++this.runningJobsSeq;
    try {
      // Every kind: a session that owns a running Code Mode, subagent or media job still works.
      const { data } = await this.reading(
        "jobs",
        this.api.native<{ data: JobInfo[] }>("GET", "/api/experimental/job", { query: { status: "running" } }),
      );
      if (seq !== this.runningJobsSeq || this.disposed) return;
      if (!sameValue(this.runningJobsSignal(), data)) this.runningJobsSignal.set(data);
    } catch {
      // What was known stands until the next read.
    }
  }

  private requestFolder(directory: string, refresh = false) {
    if (this.folderInflight.has(directory)) return;
    this.folderInflight.add(directory);
    this.folderRequestedFor.set(directory, this.syncReads);
    if (!refresh && !this.folderRequestedAt.has(directory)) {
      this.folderRequestedAt.set(directory, Date.now());
      if (this.folderHoldTimer === undefined)
        this.folderHoldTimer = setTimeout(() => {
          this.folderHoldTimer = undefined;
          this.folderHoldTick.update((n) => n + 1);
        }, FOLDER_HOLD_MS + 10);
    }
    queueMicrotask(async () => {
      // OpenCode's own Location: the folder as spelled, so a symlinked folder and the
      // folder it points to stay separate folders of one project.
      const read = this.api.folderLocation(directory).catch((error: unknown) => {
        if (isFolderMissingError(error)) return null;
        throw error;
      });
      const identity: SidebarFolderIdentity | null | undefined = await this.reading(`folder:${directory}`, read).catch(() => undefined);
      this.folderInflight.delete(directory);
      if (this.disposed) return;
      const current = this.folderStaged.get(directory) ?? this.foldersSignal().get(directory);
      // A failed refresh keeps the last answer (it is no new proof either way).
      if (refresh && current && identity === undefined) return;
      if (current && sameFolderIdentity(current.identity, identity)) return;
      this.folderStaged.set(directory, { identity });
      this.flushFolders();
    });
  }

  /**
   * Publishes one burst of folder answers with a single map clone and set, still in the microtask
   * turn the first answer read in (never a timer: rows appear no later than before). Answers are
   * already deduped and unchanged-checked against the pending burst when staged.
   */
  private readonly flushFolders = coalesced(() => {
    if (this.disposed || !this.folderStaged.size) {
      this.folderStaged.clear();
      return;
    }
    const map = new Map(this.foldersSignal());
    for (const [directory, entry] of this.folderStaged) map.set(directory, entry);
    this.folderStaged.clear();
    this.foldersSignal.set(map);
    this.saved.save();
  });

  /** Re-resolves every known folder after a reset (answers stay until the new ones land). */
  private refreshFolders() {
    for (const directory of this.foldersSignal().keys()) {
      if (this.folderRequestedFor.get(directory) === this.syncReads) continue;
      this.requestFolder(directory, true);
    }
  }

  // ---- actions ----

  /**
   * Whether this client created the session in this run: its chat
   * starts empty, so there is nothing to catch up and no "Loading conversation".
   */
  createdSession(sessionID: string): boolean {
    return this.createdSessionIDs.has(sessionID);
  }
  private readonly createdSessionIDs = new Set<string>();
  /**
   * The just-created grace registry (stores/created-session.ts): a lagging host's not-found
   * read for one of these is retried for 30 s instead of believed as a deletion.
   */
  private readonly created: CreatedSessions<SessionInfo> = createdSessions();

  /**
   * A session-scoped read that repeats while a just-created session answers not found
   * (opencode/index.ts `readCreatedSession`): believed again once the window passes.
   */
  readWhileCreated<Value>(sessionID: string, read: () => Promise<Value>, signal?: AbortSignal): Promise<Value> {
    if (!this.created.recent(sessionID)) return read();
    return readWhileJustCreated(() => this.created.recent(sessionID), read, signal);
  }

  /**
   * Records a session this client just created (the store's `rememberCreated`) and lists it, for a
   * caller that created it through `api.createSession`. `createSession` does this itself.
   */
  rememberCreated(session: SessionInfo) {
    this.createdSessionIDs.add(session.id);
    this.created.remember(session);
    this.upsertSession(session);
  }

  /**
   * Creates a session in `directory`, then sends `text` as its first prompt when given. `title`
   * is New session's optional title field: blank lets OpenCode name it from the first
   * message. `permissions` are the session's rules from its first moment (New session's Mode).
   *
   * `modelVerifiedAt` is when the form's catalog read found `model` selectable: within
   * `MODEL_VERIFICATION_MS`, and no older than the folder's latest catalog read, the model is
   * sent as is; otherwise, or when absent, the folder's catalog is read again first and a model
   * the host dropped resolves to an alias, the default or the first selectable one
   * (`resolveAvailableModel`) — or to no model at all when the catalog offers nothing
   * selectable, never the unresolved reference.
   */
  async createSession(input: {
    directory: string;
    text?: string;
    agent?: string;
    model?: ModelRef;
    files?: PromptFile[];
    title?: string;
    permissions?: PermissionRule[];
    modelVerifiedAt?: number | null;
  }): Promise<SessionInfo> {
    // A verification older than the folder's latest catalog read was superseded by that read:
    // it no longer vouches for the model, however fresh it still is by the clock.
    const latestRead = this.catalogs.get(input.directory)?.modelsVerifiedAt() ?? null;
    const verified =
      isModelVerificationFresh(input.modelVerifiedAt) &&
      (latestRead === null || (input.modelVerifiedAt ?? 0) >= latestRead);
    const model =
      input.model && !verified ? await this.currentModel(input.directory, input.model) : input.model;
    // One ID per submission. A create whose reply was lost may have made the session, and OpenCode answers
    // a second create under its ID with that session instead of making another. Keyed by what the user
    // chose, so a changed value is a new chat, and so is a lost one that has been used since.
    const submission = JSON.stringify([input.directory, input.title, input.agent, input.model, input.permissions]);
    let id = this.unanswered.get(submission);
    this.unanswered.delete(submission);
    const lost = id ? untracked(() => this.session(id!)) : undefined;
    if (!id || (lost && lost.time.updated !== lost.time.created)) id = createSessionID();
    let session: SessionInfo;
    try {
      session = await this.api.createSession({
        id,
        location: { directory: input.directory },
        ...(input.title ? { title: input.title } : {}),
        ...(input.agent ? { agent: input.agent } : {}),
        ...(model ? { model } : {}),
        ...(input.permissions ? { permissions: input.permissions } : {}),
      });
    } catch (error) {
      this.unanswered.set(submission, id);
      throw error;
    }
    this.rememberCreated(session);
    if (input.text?.trim() || input.files?.length)
      await this.sendPrompt(session.id, { text: input.text ?? "", ...(input.files ? { files: input.files } : {}) });
    return session;
  }

  /** The host's current catalog decides what runs. */
  private async currentModel(directory: string, model: ModelRef): Promise<ModelRef | undefined> {
    const catalog = (await this.api.models(directory)) ?? [];
    if (isAvailableModel(model, catalog)) return model;
    const [defaultModel, providers] = await Promise.all([this.api.defaultModel(directory), this.api.providers(directory)]);
    const resolved = resolveAvailableModel({ model, catalog, providers: providers ?? [], defaultModel: defaultModel ?? null });
    // Never hand back a reference this catalog does not list as selectable: omitting the model
    // lets the host pick its default instead of failing on an unavailable one.
    return resolved && isAvailableModel(resolved, catalog) ? resolved : undefined;
  }

  /** Sends a prompt (client `msg_` id; a retry with the same `id` does not duplicate). */
  async sendPrompt(
    sessionID: string,
    input: {
      text: string;
      files?: PromptFile[];
      delivery?: "steer" | "queue";
      id?: string;
      /** Skills the text mentions (`{ id, mention }`), loaded for this prompt. */
      skills?: SkillAttachment[];
      /** Agents the text mentions (`{ name, mention }`). */
      agents?: AgentAttachment[];
      /** The prompt's metadata, carried with it (a queued item's metadata is copied over). */
      metadata?: Record<string, unknown>;
      /**
       * False admits it to the inbox without starting a turn (Queue first
       * re-admits the queue behind a `resume: true` prompt). Omitted: the host's default.
       */
      resume?: boolean;
    },
  ): Promise<InboxItem> {
    const item = await this.api.prompt(sessionID, {
      id: input.id ?? createMessageID(),
      text: input.text,
      ...(input.files?.length ? { files: input.files } : {}),
      ...(input.skills?.length ? { skills: input.skills } : {}),
      ...(input.agents?.length ? { agents: input.agents } : {}),
      ...(input.delivery ? { delivery: input.delivery } : {}),
      ...(input.metadata ? { metadata: input.metadata } : {}),
      ...(input.resume !== undefined ? { resume: input.resume } : {}),
    });
    if (item && typeof item === "object" && "id" in item) this.chats.open.get(sessionID)?.timeline.admit(item);
    return item;
  }

  /**
   * /btw (`session.generate`): asks `prompt` from the
   * session's context without adding to its history; resolves the answer's text.
   */
  async generate(sessionID: string, prompt: string, signal?: AbortSignal): Promise<string> {
    const result = await this.api.generate(sessionID, { prompt }, signal);
    if (typeof result?.text !== "string") throw new Error("session.generate returned no text.");
    return result.text;
  }

  /**
   * A session's automatic Claude resumes (`usePoolResumeControls`): retain it
   * while shown. Read again on the session's execution, inbox, archive and delete events, on config
   * changes, reconnects and `refreshPoolResumes()`. `rows()` lists them while the read is ready.
   */
  poolResume(sessionID: string): PoolResumeRead {
    return this.poolResumes.session(sessionID);
  }

  /** The app came back to the foreground (`refreshPoolResumes`): reads every shown session's again, once. */
  readonly refreshPoolResumes = coalesced(() => this.poolResumes.refreshOnResume());

  /**
   * "Cancel automatic resume": deletes the session's resumes and checks none is left; throws
   * "Automatic resume is still scheduled. Try again." otherwise. Resolves how many it deleted.
   * Call it after creating or deleting automations elsewhere too, or `poolResume(id).refresh()`.
   */
  cancelPoolResume(sessionID: string, signal?: AbortSignal): Promise<number> {
    return this.poolResumes.cancel(sessionID, signal);
  }

  /**
   * /compact (`session.compact`): compacts the session's context. It returns once OpenCode accepts
   * it; the compaction arrives as events (the "Compacting..." then "Context manually compacted" marker). Mid-turn it
   * waits in the session's inbox for the turn to end.
   */
  async compact(sessionID: string, signal?: AbortSignal): Promise<void> {
    await this.api.compact(sessionID, signal);
  }

  /**
   * Stop (`store.stopSession`): cancels the session's automatic resumes, then interrupts it. A failed
   * cancel does not hold the interrupt back; it is thrown after it.
   */
  async stopSession(sessionID: string, signal?: AbortSignal) {
    const failed = await this.poolResumes.cancel(sessionID, signal).then(() => null, (error: unknown) => ({ error }));
    await this.api.interrupt(sessionID);
    if (failed) throw new Error(`Stopped, but the automatic resume may still be scheduled: ${errorMessage(failed.error)}`);
  }

  async rename(sessionID: string, title: string): Promise<void> {
    const next = title.trim();
    if (!next) throw new ApiError("A session needs a title.", 400);
    await this.api.updateSession(sessionID, { title: next });
    this.patchSession(sessionID, (info) => ({ ...info, title: next }));
  }

  /**
   * Step one of archiving: what it affects. `scope: "local"` previews the local-only archive a
   * host offers when the folder cannot be inspected (`inspection.recovery.available`).
   */
  async inspectArchive(sessionID: string, options: { scope?: "local" } = {}): Promise<ArchiveCheck> {
    return this.api.inspectArchive(sessionID, options.scope);
  }

  /**
   * Step two: archives what `inspectArchive` showed (fails if the tree changed since). A local
   * inspection archives with `scope: "local"`. A loaded archive is read again.
   */
  async archive(sessionID: string, check: ArchiveCheck): Promise<void> {
    const token = this.beginOptimisticArchive(sessionID);
    try {
      await this.archiveChecked(sessionID, check);
    } catch (error) {
      this.rollbackOptimisticArchive(token);
      throw error;
    }
  }

  /** Hides the session at once: the tree drops it while its archive is confirmed and committed. */
  private beginOptimisticArchive(sessionID: string): string | null {
    const info = this.session(sessionID);
    if (!info || info.time.archived !== undefined) return null;
    batch(() => {
      this.patchSession(sessionID, (current) => ({ ...current, time: { ...current.time, archived: Date.now() } }));
      this.optimisticArchives.update((ids) => new Set(ids).add(sessionID));
    });
    return sessionID;
  }

  /** True while the archive is only optimistic: the tree hides the session, but the host has not committed it yet. */
  archivePending(sessionID: string): boolean {
    return this.optimisticArchives().has(sessionID);
  }

  private dropOptimisticArchive(sessionID: string): void {
    if (this.optimisticArchives().has(sessionID)) this.optimisticArchives.update((ids) => new Set([...ids].filter((id) => id !== sessionID)));
  }

  private rollbackOptimisticArchive(sessionID: string | null): void {
    if (sessionID === null) return;
    batch(() => {
      this.patchSession(sessionID, (info) => {
        if (info.time.archived === undefined) return info;
        const { archived: _archived, ...time } = info.time;
        return { ...info, time };
      });
      this.dropOptimisticArchive(sessionID);
    });
  }

  /** `archive`, with `verify` given the host's reply before the catalog changes. */
  private async archiveChecked(sessionID: string, check: ArchiveCheck, verify?: (result: unknown) => void): Promise<void> {
    const result = await this.api.archive(sessionID, check.expectedTreeRevision, check.inspection?.scope === "local" ? "local" : undefined);
    verify?.(result);
    const now = Date.now();
    batch(() => {
      this.patchSession(sessionID, (info) => ({ ...info, time: { ...info.time, archived: info.time.archived ?? now } }));
      this.dropOptimisticArchive(sessionID);
    });
    await this.reloadArchive();
  }

  /**
   * The app's whole archive flow: inspect; when the host
   * offers local recovery, inspect again with `scope: "local"` ("Local archive recovery is
   * unavailable." if it does not answer locally); ask `confirm` with the inspection; archive the
   * revision confirmed. Resolves false when `confirm` declines.
   */
  async archiveBranch(
    sessionID: string,
    confirm: (inspection: ArchiveCheck["inspection"]) => boolean | Promise<boolean>,
  ): Promise<boolean> {
    return this.runArchiveBranch(sessionID, confirm);
  }

  private async runArchiveBranch(
    sessionID: string,
    confirm: (inspection: ArchiveCheck["inspection"]) => boolean | Promise<boolean>,
    verify?: (result: unknown) => void,
  ): Promise<boolean> {
    const token = this.beginOptimisticArchive(sessionID);
    try {
      let check = await this.inspectArchive(sessionID);
      if (check.inspection?.recovery?.available) {
        check = await this.inspectArchive(sessionID, { scope: "local" });
        if (check.inspection?.scope !== "local") throw new ApiError("Local archive recovery is unavailable.", 409);
      }
      if (!(await confirm(check.inspection))) {
        this.rollbackOptimisticArchive(token);
        return false;
      }
      await this.archiveChecked(sessionID, check, verify);
      return true;
    } catch (error) {
      this.rollbackOptimisticArchive(token);
      throw error;
    }
  }

  async unarchive(sessionID: string): Promise<void> {
    await this.api.unarchive(sessionID);
    // The catalog's archived flag leaves with the session now: the re-read queued below lands a debounce later.
    this.patchSession(sessionID, (info) => {
      const { archived: _archived, ...time } = info.time;
      return { ...info, time };
    });
    this.archivedSignal.update((list) => list?.filter((session) => session.id !== sessionID));
    this.queueRefresh(sessionID);
    await this.reloadArchive();
  }

  // ---- fork / rewind (round 7) ----

  /**
   * `session.fork`: the footer's Fork and the reply's native fork.
   * Copies the messages before `before` (exclusive), or the whole session without it, and puts the
   * fork in the catalog so its route opens at once.
   */
  async fork(sessionID: string, options: { before?: string; signal?: AbortSignal } = {}): Promise<SessionInfo> {
    const fork = await this.api.fork(sessionID, options.before, options.signal);
    if (fork?.id && !this.disposed) this.upsertSession(fork);
    return fork;
  }

  /**
   * The reply menu's "Fork": forks through the
   * reply `throughMessageID`, its closing idle record included. Needs the session open; throws
   * "That reply is no longer available. Refresh the session before forking." otherwise.
   */
  forkReply(sessionID: string, throughMessageID: string, options: { signal?: AbortSignal } = {}): Promise<SessionInfo> {
    const timeline = this.timeline(sessionID);
    if (!timeline) return Promise.reject(new Error(FORK_REPLY_UNAVAILABLE));
    let before: string | undefined;
    try {
      before = timeline.forkBefore(throughMessageID);
    } catch (error) {
      return Promise.reject(error);
    }
    return this.fork(sessionID, { ...(before ? { before } : {}), ...(options.signal ? { signal: options.signal } : {}) });
  }

  /**
   * The reply menu's "Fork with transcript": the conversation through
   * `throughMessageID` as text and as the new session's "Chat history.txt" attachment. The app
   * then opens a new-session draft in the same folder with `file` attached and the open
   * composer's agent and model; that draft is the caller's. Pass `describeTool` to name tool calls
   * as the timeline does (see `TranscriptToolDescriber`). Needs the reply loaded in the open session.
   */
  async forkTranscript(
    sessionID: string,
    throughMessageID: string,
    options: { describeTool?: TranscriptToolDescriber; capturedAt?: Date; signal?: AbortSignal } = {},
  ): Promise<{ text: string; file: PreparedPromptFile }> {
    const timeline = this.timeline(sessionID);
    const session = this.session(sessionID) ?? timeline?.info();
    if (!session) throw new ForkTranscriptError(FORK_REPLY_UNAVAILABLE);
    const text = await buildForkTranscript({
      session,
      hostLabel: this.name(),
      through: throughMessageID,
      capturedAt: options.capturedAt ?? new Date(),
      ...(options.signal ? { signal: options.signal } : {}),
      hasMessage: (id) => !!timeline?.messages().some((message) => message.id === id),
      read: (request, signal) => this.listMessagePage(request, signal),
      index: (input, signal) => this.api.messageIndex(input, signal),
      ...(this.chats.pageLimits.has(sessionID) ? { pageLimit: this.chats.pageLimits.get(sessionID)! } : {}),
      ...(options.describeTool ? { describeTool: options.describeTool } : {}),
    });
    const file = await transcriptPromptFile(text, session.title);
    options.signal?.throwIfAborted();
    return { text, file };
  }

  /**
   * Whether the user message rewind menu is offered: the host is connected and the session is
   * known, not archived and not running.
   */
  canRewind(sessionID: string): boolean {
    const info = this.session(sessionID);
    return this.connected() && !!info && !info.time.archived && !sessionIsRunning(this.sessionStatus(sessionID));
  }

  /**
   * The rewind menu's action: stages a revert to the user
   * message `messageID` (`files`: "Rewind conversation and files"), then commits it, then re-reads
   * the session and its timeline. A failed commit throws `RewindIncompleteError` ("Rewind didn't
   * finish. Choose the message again to complete it.") and leaves the stage in place.
   * Resolves the rewound prompt's text and, asked for `attachments`, its files ready to send again, or
   * null when it did nothing: `messageID` is not a loaded, delivered prompt of the open session, or a turn
   * is running. The files are in hand before anything is cut, so one that can't be brought back fails the
   * rewind with the history whole. `signal` only skips the re-reads, as in the app.
   */
  async rewind(
    sessionID: string,
    messageID: string,
    files: boolean,
    options: { signal?: AbortSignal; attachments?: boolean } = {},
  ): Promise<{ text: string; files: PreparedPromptFile[] } | null> {
    const timeline = this.timeline(sessionID);
    const queued = new Set(timeline?.inbox().map((item) => item.id) ?? []);
    const message = queued.has(messageID) ? undefined : timeline?.messages().find((item) => item.id === messageID);
    if (!message || (message.type !== "user" && !isAutomationWake(message)) || sessionIsRunning(this.sessionStatus(sessionID)))
      return null;
    const restored = options.attachments && message.type === "user" && message.files?.length ? await this.restoredFiles(message.files) : [];
    // Reading and uploading take time: a turn that started meanwhile ends the rewind before it cuts.
    if (restored.length && sessionIsRunning(this.sessionStatus(sessionID))) return null;
    await this.api.revertStage(sessionID, messageID, files);
    try {
      await this.api.revertCommit(sessionID);
    } catch (error) {
      throw new RewindIncompleteError(error);
    }
    if (!options.signal?.aborted) {
      if (timeline) await timeline.load();
      else await this.refreshSessionNow(sessionID);
    }
    return { text: message.text, files: restored };
  }

  /**
   * A delivered prompt's attachments as a draft's again. OpenCode keeps each file's bytes on the message, so
   * its source is not read; a folder goes back by its `file:` URI, as attaching it did.
   */
  private async restoredFiles(files: readonly StoredFileAttachment[]): Promise<PreparedPromptFile[]> {
    const isFolder = (file: StoredFileAttachment) => file.mime === "application/x-directory";
    try {
      const prepared = await this.preparePromptFiles(files.filter((file) => !isFolder(file)).map((file) => ({
        fileName: file.name ?? "File",
        mimeType: file.mime,
        byteSize: (file as MessageFile).bytes,
        readBytes: async () => {
          // A file the read named by ref is fetched here, before anything is cut: a revert deletes what it alone held.
          const { data, uri } = file as MessageFile;
          if (data !== undefined) return Buffer.from(data, "base64");
          if (uri && isStoredMedia(uri)) return Buffer.from(await readStoredMedia(this.api, uri), "base64");
          throw new Error(`${file.name ?? "A file"} is not in the chat history.`);
        },
      })));
      let next = 0;
      return files.map((file) => {
        let restored: PreparedPromptFile;
        if (!isFolder(file)) restored = prepared[next++]!;
        else {
          const name = file.name ?? "Folder";
          if (file.source.type !== "uri") throw new Error(`${name} is not in the chat history.`);
          restored = { id: attachmentId(), name, mimeType: file.mime, size: 0, part: { uri: file.source.uri, name }, hostId: this.id };
        }
        const { description, mention } = file;
        return { ...restored, part: { ...restored.part, ...(description ? { description } : {}), ...(mention ? { mention } : {}) } };
      });
    } catch (error) {
      throw new Error(`Nothing was rewound: ${errorMessage(error)}`);
    }
  }

  /** Re-reads one session now (a failed read keeps the record). */
  async refreshSessionNow(sessionID: string): Promise<void> {
    const info = await this.api.getSession(sessionID).catch(() => null);
    if (info?.id && !this.disposed) this.upsertSession(info);
  }

  /**
   * A session's archived branch (components/archived-agent-callout.tsx `findBranch` over History's
   * archived tree): the session and its archived descendants, children nested. Reads the archive
   * each call, as the app does on Unarchive's press, and refreshes `archivedSessions()` if it is
   * loaded. Undefined when the archive does not list the session; a failed read rejects.
   */
  async archivedBranch(sessionID: string): Promise<SessionNode | undefined> {
    const archive = this.archivedSignal() === undefined ? await this.api.listAllSessions({ archived: true }) : await this.readArchive();
    if (this.disposed) return undefined;
    const catalog = [...this.sessionsSignal().values()];
    const held = new Set(catalog.map((info) => info.id));
    const nodes = archivedSessions([
      {
        serverId: this.id,
        catalog: [...catalog, ...archive.filter((info) => !held.has(info.id))],
      },
    ]);
    const find = (list: readonly SessionNode[]): SessionNode | undefined => {
      for (const node of list) {
        if (node.session.id === sessionID) return node;
        const found = find(node.children);
        if (found) return found;
      }
      return undefined;
    };
    return find(nodes);
  }

  /**
   * Unarchive a session: the session, then each archived child, depth
   * first. Given an id it reads the branch first (`archivedBranch`); a session the archive does not
   * list, or whose read failed, is restored alone. `onRestored` reports each session restored
   * before a later failure ends the walk (the app reports a child's failure as a toast once the
   * session itself is back). Restored sessions are re-read and a loaded archive is read again.
   */
  async unarchiveBranch(target: string | SessionNode, onRestored?: (sessionID: string) => void): Promise<void> {
    const branch = typeof target === "string" ? await this.archivedBranch(target).catch(() => undefined) : target;
    const restored: string[] = [];
    const restore = async (node: SessionNode): Promise<void> => {
      await this.api.unarchive(node.session.id);
      restored.push(node.session.id);
      onRestored?.(node.session.id);
      for (const child of node.children) await restore(child);
    };
    try {
      if (branch) await restore(branch);
      else if (typeof target === "string") {
        await this.api.unarchive(target);
        restored.push(target);
        onRestored?.(target);
      }
    } finally {
      if (restored.length && !this.disposed) {
        const ids = new Set(restored);
        this.archivedSignal.update((list) => list?.filter((session) => !ids.has(session.id)));
        for (const id of restored) this.queueRefresh(id);
        await this.reloadArchive();
      }
    }
  }

  /** Re-reads the archive if something has read it (a failed read keeps the list). */
  private async reloadArchive(): Promise<void> {
    if (this.archivedSignal() === undefined || this.disposed) return;
    await this.readArchive().catch(() => {});
  }

  async deleteSession(sessionID: string): Promise<void> {
    await this.api.deleteSession(sessionID);
    this.created.remove(sessionID);
    const map = new Map(this.sessionsSignal());
    map.delete(sessionID);
    batch(() => {
      this.setCatalog(map, [sessionID]);
      this.forgetSessions([sessionID]);
    });
  }

  /** Reads archived sessions into `archivedSessions()`. */
  async loadArchived(): Promise<void> {
    await this.readArchive();
  }

  /** Of a session that changed while the archive was read, what is held stands: the answer can be from before it. */
  private async readArchive(): Promise<readonly SessionInfo[]> {
    const changed = new Set<string>();
    this.archiveReads.add(changed);
    try {
      const list = await this.reading("archive", this.api.listAllSessions({ archived: true }));
      const held = (this.archivedSignal() ?? this.sessions()).filter((session) => session.time.archived && changed.has(session.id));
      const archive = [...held, ...list.filter((session) => !changed.has(session.id))];
      if (!this.disposed && this.archiveReads.has(changed)) this.archivedSignal.set(archive);
      // One asked before this one answers for nothing any more.
      for (const read of this.archiveReads) {
        if (read === changed) break;
        this.archiveReads.delete(read);
      }
      return archive;
    } finally {
      this.archiveReads.delete(changed);
    }
  }

  setAgent(sessionID: string, agent: string) {
    return this.api.setAgent(sessionID, agent);
  }

  setModel(sessionID: string, model: ModelRef) {
    return this.api.setModel(sessionID, model);
  }

  /** Answers a permission request. A request someone else answered first just goes away. */
  async replyPermission(request: PermissionRequest, decision: PermissionDecision, message?: string): Promise<void> {
    await this.api.replyPermission(request.sessionID, request.id, decision, message).catch(nullIfNotFound);
    this.dropInput(this.permissionsSignal, request.sessionID, request.id);
    // Without a message, Deny ends the turn.
    if (decision === "reject" && !message) await this.deliverSteers(request.sessionID);
  }

  async replyForm(form: FormInfo, answer: FormAnswer): Promise<void> {
    await this.api.replyForm(form, answer);
    this.dropForm(form);
  }

  async cancelForm(form: FormInfo, message?: string): Promise<void> {
    await this.api.cancelForm(form, message).catch(nullIfNotFound);
    this.dropForm(form);
    if (form.sessionID !== "global") await this.deliverSteers(form.sessionID);
  }

  /**
   * Delivers what was steered into a turn that Deny or Dismiss just ended: OpenCode leaves it in the
   * inbox. A failure keeps it there, where the composer lists it as not sent.
   */
  private async deliverSteers(sessionID: string) {
    try {
      for (const item of await this.api.listInbox(sessionID))
        if (item.type === "user" && item.delivery === "steer") await this.deliverSteer(sessionID, item.id);
    } catch (error) {
      console.error("[HostStore] could not deliver a steered message", error);
    }
  }

  private dropForm(form: FormInfo) {
    this.dropInput(this.formsSignal, form.sessionID, form.id);
  }

  /** Drops one pending permission or form from its session's list. */
  private dropInput<V extends { id: string }>(
    target: InputMap<V>,
    sessionID: string,
    id: string,
  ) {
    this.setList(target, sessionID, (target().get(sessionID) ?? EMPTY).filter((entry) => entry.id !== id));
  }

  /** Records that the user viewed the session (clears unread). Only call when the user opens it. */
  /**
   * Marks a session read: clears a manual "unread" mark, then views it up to its idle time when it
   * completed since it was last viewed. `known` is the caller's row, for a session this host's list
   * does not hold.
   */
  async markRead(sessionID: string, known?: SessionInfo): Promise<void> {
    const session = this.session(sessionID) ?? known;
    if (!session) return;
    const marked = !!sessionAnnotation(session)?.unread;
    if (marked) await this.applyAnnotation(sessionID, [{ op: "unread.set", unread: false }]);
    const idle = session.time.idle ?? 0;
    if (idle > (session.time.viewed ?? 0)) await this.api.view(sessionID, idle);
    if (marked) this.queueRefresh(sessionID);
  }

  /** "Mark as unread" (session-actions.ts): an `unread` mark on the session's annotation. */
  async markUnread(sessionID: string): Promise<void> {
    await this.applyAnnotation(sessionID, [{ op: "unread.set", unread: true }]);
    this.queueRefresh(sessionID);
  }

  private applyAnnotation(sessionID: string, ops: unknown[]) {
    return this.api.rpc<{ annotation: unknown }>("annotations.apply", { sessionID, ops });
  }

  /**
   * Puts the annotation an `annotations.apply` reply carries on the cached owner, so the Side chat it listed reads
   * as listed at once. A reply no newer than the cache changes nothing. A reply without a usable annotation (an older
   * plugin) falls back to the known edit on the cached record at the next revision, as the plugin applies it (its
   * `rev++`); the queued re-read confirms.
   *
   * The owner's record is then held (`annotationHolds`) for `ANNOTATION_HOLD_MS`, again with each edit adopted: a read
   * begun before the edit was acknowledged, or an event's copy, can land after the reply and must not unlist the Side
   * chat whose tab is opening. The hold is time-bounded, not a wait for a confirming read, because no read ordering
   * tells a late old record from a current one; past it the host's records are taken as they come.
   */
  private adoptListedSideChat(ownerID: string, sideChatID: string, replied: unknown) {
    if (this.disposed) return;
    let heldRev: number | null = null;
    this.patchSession(ownerID, (session) => {
      const held = sessionAnnotation(session);
      const reply = sessionAnnotation({ id: ownerID, metadata: { "opencode-improved": replied } });
      let record: unknown;
      if (reply) {
        heldRev = Math.max(held?.rev ?? 0, reply.rev);
        if (held && held.rev >= reply.rev) return session;
        record = replied;
      } else {
        if (held?.sideChats?.includes(sideChatID)) {
          heldRev = held.rev;
          return session;
        }
        const rev = (held?.rev ?? 0) + 1;
        heldRev = rev;
        record = {
          v: 1,
          sessionID: ownerID,
          rev,
          ...(held?.unread ? { unread: held.unread } : {}),
          sideChats: [...(held?.sideChats ?? []), sideChatID],
        };
      }
      return { ...session, metadata: { ...session.metadata, "opencode-improved": record } };
    });
    if (heldRev !== null) this.annotationHolds.set(ownerID, { rev: heldRev, until: Date.now() + ANNOTATION_HOLD_MS });
    // A catalog read in flight began before the edit: re-read the owner as it lands.
    this.touched?.add(ownerID);
  }

  /**
   * While the owner's record is held (`adoptListedSideChat`), a record that reaches it with an older annotation than the
   * cache holds, or none, keeps the cached one: it is a read begun before the edit was acknowledged or an event's
   * stale copy, and a listed Side chat is not unlisted by it. A record at the held revision or newer replaces the
   * cache (another client closing the Side chat, or clearing unread, bumps it). A record with an unreadable annotation
   * is left alone: that is the host's state to show. Every path that brings an owner record asks: the catalog read,
   * the re-reads, `upsertSession` and the info events. With no hold, or once it has lapsed, every record replaces the
   * cache.
   */
  private preservingNewerAnnotation(session: SessionInfo): SessionInfo {
    const hold = this.annotationHolds.get(session.id);
    if (!hold) return session;
    if (Date.now() >= hold.until) {
      this.annotationHolds.delete(session.id);
      return session;
    }
    const current = this.sessionsSignal().get(session.id);
    const held = current ? sessionAnnotation(current) : null;
    if (!current || !held) return session;
    const raw = session.metadata?.["opencode-improved"];
    if (raw != null && !sessionAnnotation(session)) return session;
    if ((sessionAnnotation(session)?.rev ?? -1) >= Math.max(held.rev, hold.rev)) return session;
    return { ...session, metadata: { ...session.metadata, "opencode-improved": current.metadata?.["opencode-improved"] } };
  }

  /** Drops the holds that have lapsed (each catalog read; a hold also lapses where it is asked). */
  private sweepAnnotationHolds() {
    const now = Date.now();
    for (const [id, hold] of this.annotationHolds) if (now >= hold.until) this.annotationHolds.delete(id);
  }

  /**
   * Hides a project from Hoorse (`projects.hide`): its rows and picker entry go away; its files,
   * sessions and worktrees stay on the host. Opening a folder in it restores it (`unhideProject`).
   * `hiddenProjectIDs()` takes the plugin's reply (re-read when the reply has no list) and
   * `controlFolder()` is read again. Resolves the hidden list.
   */
  async hideProject(projectID: string): Promise<HiddenProjectList> {
    const result = await this.api.rpc<{ projectIDs?: string[]; rev?: number }>("projects.hide", { projectID, hidden: true });
    let hidden: HiddenProjectList;
    if (Array.isArray(result?.projectIDs)) {
      hidden = { projectIDs: result.projectIDs, rev: typeof result.rev === "number" ? result.rev : 0 };
      if (!this.disposed) this.saved.setHidden(hidden.projectIDs);
    } else {
      if (!this.disposed) this.saved.setHidden([...new Set([...this.hiddenSignal(), projectID])]);
      hidden = await this.refreshHiddenProjects().catch(() => ({ projectIDs: [...this.hiddenSignal()], rev: 0 }));
    }
    this.saved.save();
    await this.refreshControlFolder().catch(() => {});
    return hidden;
  }

  /**
   * Why the project catalog didn't read (tracked; the projects screen's "Couldn't load projects from
   * host …" banner): the failed projects list, else the control folder
   * (`info.get`), else the hidden list, from the last sync or refresh of each. Null when all read.
   * The raw error: format it as the feature does (`settingsError`).
   */
  projectsError(): unknown {
    const errors = this.projectReadErrors();
    return errors.projects ?? errors.control ?? errors.hidden ?? null;
  }

  /** The banner's Retry (the catalog's `refetch`): reads the projects, control folder and hidden list again. */
  async retryProjects(): Promise<void> {
    await Promise.allSettled([this.refreshProjects(), this.refreshControlFolder(), this.refreshHiddenProjects()]);
  }

  private setProjectReadError(part: "projects" | "control" | "hidden", error: unknown) {
    if (this.disposed) return;
    const current = this.projectReadErrors();
    if (current[part] === error) return;
    this.projectReadErrors.set({ ...current, [part]: error });
  }

  /** Reads the hidden projects (`projects.hidden.list`) into `hiddenProjectIDs()` and resolves them. */
  async refreshHiddenProjects(signal?: AbortSignal): Promise<HiddenProjectList> {
    let result: Awaited<ReturnType<OpenCodeApi["hiddenProjects"]>>;
    try {
      result = await this.api.hiddenProjects(signal);
    } catch (error) {
      if (!signal?.aborted) this.setProjectReadError("hidden", error ?? new Error("Couldn't read hidden projects"));
      throw error;
    }
    const hidden = { projectIDs: Array.isArray(result?.projectIDs) ? result.projectIDs : [], rev: typeof result?.rev === "number" ? result.rev : 0 };
    batch(() => {
      this.setProjectReadError("hidden", null);
      if (!this.disposed) this.saved.setHidden(hidden.projectIDs);
    });
    this.saved.save();
    return hidden;
  }

  /** Reads the control folder (`info.get`) into `controlFolder()` and resolves it. */
  async refreshControlFolder(signal?: AbortSignal): Promise<string | null> {
    let info: Awaited<ReturnType<OpenCodeApi["info"]>>;
    try {
      info = await this.api.info(signal);
    } catch (error) {
      if (!signal?.aborted) {
        this.markFoldersAnswered("control");
        this.setProjectReadError("control", error ?? new Error("Couldn't read the control folder"));
      }
      throw error;
    }
    const folder = info?.controlFolder ?? null;
    batch(() => {
      this.setProjectReadError("control", null);
      if (!this.disposed) this.controlFolderSignal.set(folder);
      this.markFoldersAnswered("control");
    });
    this.saved.save();
    return folder;
  }

  /**
   * Restores a hidden project before opening one of its folders: un-hides every hidden id of the
   * project's family (worktree folders folded into it), then checks it took. Throws "Project is
   * still hidden…" when it did not. `hiddenProjectIDs()` follows every read and reply; after an
   * un-hide `controlFolder()` is read again.
   */
  async unhideProject(folder: { projectID: string; directory: string }): Promise<void> {
    const hiddenIDs = (await this.refreshHiddenProjects()).projectIDs;
    if (!hiddenIDs.length) return;
    try {
      await this.restoreHiddenFamily(folder, hiddenIDs);
    } finally {
      await this.refreshControlFolder().catch(() => {});
    }
  }

  private async restoreHiddenFamily(folder: { projectID: string; directory: string }, hiddenIDs: readonly string[]): Promise<void> {
    const familyHidden = async (hidden: readonly string[]) => {
      const projects = await this.readProjects();
      const project =
        findProjectByID(projects, folder.projectID) ??
        projects.find((entry) => entry.id !== "global" && entry.canonical === folder.directory);
      return project ? hidden.filter((id) => hasProjectID(project, id)) : [];
    };
    const hidden = await familyHidden(hiddenIDs);
    if (!hidden.length) return;
    for (const projectID of hidden) {
      try {
        const result = await this.api.rpc<{ projectIDs?: string[] }>("projects.hide", { projectID, hidden: false });
        if (Array.isArray(result?.projectIDs)) this.saved.setHidden(result.projectIDs);
      } catch {
        // A lost reply is not a failure if the flag is already gone. Check below.
      }
    }
    const after = (await this.refreshHiddenProjects()).projectIDs;
    if ((await familyHidden(after)).length) throw new Error("Project is still hidden. Try opening it again to restore it.");
  }

  // ---- composer: commands, skills, files, queued prompts, permissions ----

  /**
    * The folder's commands and skills for a view that reads them now (agent-commands `AgentCommandsProvider`'s query,
    * enabled while its chat can write). The first holder, or the first after it went stale, reads them; held, they
    * follow the folder's catalog events and restarts. Released by the last holder, they are stale (the folder's events
    * stop arriving once no view holds it) and kept for the next holder to show while it reads.
    */
  holdCommandCatalog(directory: string): { catalog: CommandCatalog; release: () => void } {
    let catalog = this.commandCatalogs.get(directory);
    if (!catalog) {
      catalog = new CommandCatalog(this.api, directory);
      this.commandCatalogs.set(directory, catalog);
    }
    const held = catalog;
    held.holds++;
    if (held.stale && this.connected()) void held.refresh();
    let released = false;
    return {
      catalog: held,
      release: () => {
        if (released) return;
        released = true;
        if (--held.holds === 0) held.stale = true;
      },
    };
  }

  /** Reads the held command catalogs of folders the host still knows (of `directory`, or all); the others go stale. */
  private refreshCommandCatalogs(directory?: string) {
    const activeFolders = this.activeCatalogFolders();
    for (const [dir, catalog] of this.commandCatalogs) {
      if (directory && dir !== directory) continue;
      if (catalog.holds > 0 && this.connected() && activeFolders.has(dir)) void catalog.refresh();
      else catalog.stale = true;
    }
  }

  /**
   * Files and folders in `directory` matching `query` (`fs.find`), as ranked by OpenCode, paths
   * relative to it. `limit` defaults to 30 (the composer's @-menu).
   */
  findFiles(
    directory: string,
    query: string,
    options: { limit?: number; type?: "file" | "directory"; signal?: AbortSignal } = {},
  ): Promise<FsEntry[]> {
    return this.api.findFiles(directory, query, { limit: options.limit ?? 30, ...(options.type ? { type: options.type } : {}) }, options.signal);
  }

  /**
   * The composer's `#` list (`work.search`): open issues and pull requests of the GitHub repositories in the session's
   * folder (or a folder of this host: a New session draft's) whose number starts with, or whose title holds, `query`; newest first.
   */
  searchHash(scope: WorkSearchScope, query: string, options: { signal?: AbortSignal } = {}): Promise<WorkSearchResponse> {
    return this.api.workSearch(scope, query, options.signal);
  }

  /** `work.resolve`: which of those repositories have each of `numbers`, for a send's typed `#N`. */
  resolveHash(sessionID: string, numbers: number[], options: { signal?: AbortSignal } = {}): Promise<WorkResolveResponse> {
    return this.api.workResolve(sessionID, numbers, options.signal);
  }

  /**
   * Runs a slash command (`session.command`): `text` is its arguments. Like a prompt it returns once
   * queued; the run arrives as events. An archived session is unarchived.
   */
  runCommand(
    sessionID: string,
    input: {
      name: string;
      text: string;
      files?: PromptFile[];
      skills?: SkillAttachment[];
      agents?: AgentAttachment[];
      delivery?: InboxDelivery;
    },
  ): Promise<void> {
    return this.api.sessionCommand(sessionID, {
      name: input.name,
      text: input.text,
      ...(input.files?.length ? { files: input.files } : {}),
      ...(input.skills?.length ? { skills: input.skills } : {}),
      ...(input.agents?.length ? { agents: input.agents } : {}),
      ...(input.delivery ? { delivery: input.delivery } : {}),
    });
  }

  /** Changes a queued prompt's delivery (`session.inbox.update`); `steer` joins the running turn. */
  setInboxDelivery(sessionID: string, inboxID: string, delivery: InboxDelivery): Promise<void> {
    return this.api.updateInbox(sessionID, inboxID, delivery);
  }

  /** "Send queued message now" (session/screen.tsx): steers the queued prompt into the running turn. */
  sendQueuedNow(sessionID: string, inboxID: string): Promise<void> {
    return this.setInboxDelivery(sessionID, inboxID, "steer");
  }

  /** Drops a queued prompt that was not delivered yet (`session.inbox.cancel`). */
  cancelQueued(sessionID: string, inboxID: string): Promise<void> {
    return this.api.cancelInbox(sessionID, inboxID);
  }

  /** Delivers a steer no turn picked up. OpenCode refuses steering it again, so it goes through the queue. */
  async deliverSteer(sessionID: string, inboxID: string): Promise<void> {
    await this.setInboxDelivery(sessionID, inboxID, "queue");
    await this.setInboxDelivery(sessionID, inboxID, "steer");
  }

  /** Cancels a pending prompt. True when it had been sent after all: the cancel answers OK either way. */
  async removePrompt(sessionID: string, inboxID: string): Promise<boolean> {
    await this.cancelQueued(sessionID, inboxID);
    return !!(await this.api.getMessage(sessionID, inboxID).catch(nullIfNotFound));
  }

  /**
   * Sets the session's permission rules (`session.update {permissions}`, the mode picker). The
   * route returns no body, so the rules apply here at once and the record is read again (as the
   * app's `refresh()`); the `session.permissions` event confirms them.
   */
  async setPermissions(sessionID: string, permissions: PermissionRule[]): Promise<void> {
    await this.api.updateSession(sessionID, { permissions });
    this.patchSession(sessionID, (info) => ({ ...info, permissions }));
    this.queueRefresh(sessionID);
  }

  // ---- attachments ----

  /**
   * Uploads bytes to the host's upload folder (the daemon's `file.upload`); `uri` is the
   * `file:` URI a prompt sends. Throws the daemon's error.
   */
  async uploadFile(input: { fileName: string; mimeType: string; bytes: Uint8Array }): Promise<{ path: string; uri: string }> {
    const { path } = await this.link.transport.uploadFile(input);
    return { path, uri: fileUri(path) };
  }

  /**
   * Prepares attachments: each file at most 4 MiB
   * with `usedBytes` already in the draft, inlined when it is ≤ 256 KiB or an image, else uploaded
   * here and sent as `file:`. Checks the whole selection before uploading anything.
   */
  async preparePromptFiles(files: readonly PromptFileSource[], usedBytes = 0): Promise<PreparedPromptFile[]> {
    const prepared = await preparePromptFiles(files, (input) => this.uploadFile(input), usedBytes);
    return prepared.map((file) => ({ ...file, hostId: this.id }));
  }

  /**
   * A file in `directory` as an attachment source: read
   * through the folder service (up to 4 MiB + 1, so an oversized file is refused), the whole file or
   * a line range. Pass it to `preparePromptFiles`, or use `attachFolderFile`.
   */
  folderFile(directory: string, path: string, selection: FolderFileSelection = { kind: "whole_file" }): PromptFileSource {
    const label = folderFileLabel(path, selection);
    return {
      fileName: path.split(/[\\/]/).pop() || "file",
      promptName: label,
      mimeType: mimeTypeForPath(path),
      subtitle: label,
      readBytes: async () => {
        const file = await this.files.read(directory, escapeExplorerPath(path), PROMPT_FILES_MAX_BYTES + 1);
        return selectFolderFileBytes(file.bytes, selection);
      },
    };
  }

  /** An @-mentioned file of `directory` ready to send (`folderFile` → `preparePromptFiles`). */
  async attachFolderFile(
    directory: string,
    path: string,
    selection: FolderFileSelection = { kind: "whole_file" },
    usedBytes = 0,
  ): Promise<PreparedPromptFile> {
    const [file] = await this.preparePromptFiles([this.folderFile(directory, path, selection)], usedBytes);
    return file!;
  }

  /** An @-mentioned folder: OpenCode expands it from its `file:` URI (no bytes are read). */
  attachDirectory(directory: string, path: string): PreparedPromptFile {
    return { ...directoryPromptFile(directory, path), hostId: this.id };
  }

  // ---- Add project ----

  /**
   * The project paths the Add project picker recommends (useProjectCatalog `visibleProjects`):
   * visible projects' folders, once the control folder is known (tracked).
   */
  recommendedProjectPaths(): string[] {
    const control = this.controlFolder();
    if (control === null) return [];
    return projectOptions(this.projects(), control, this.hiddenProjectIDs()).map((project) => project.canonical);
  }

  /**
   * Host folders matching a typed query: an absolute path searches its
   * parent for the last segment, anything else searches the home folder by name. Absolute paths
   * come back, ranked by the daemon (`directory_suggestions`, folders only, 30 by default).
   */
  async suggestDirectories(query: string, options: { limit?: number } = {}): Promise<string[]> {
    const transport = this.link.transport;
    const search = folderSearch(query);
    const payload = await transport.getDirectorySuggestions({
      ...search.input,
      includeDirectories: true,
      includeFiles: false,
      limit: options.limit ?? 30,
    });
    if (payload.error) throw new Error(payload.error);
    return payload.directories.map(search.resolve);
  }

  private knownHomeDirectory: string | undefined;
  private homeDirectoryLookup: Promise<string | undefined> | undefined;

  /**
   * The host's home folder, read off a `~` search (see homeFromTildeSearch): the daemon reports
   * no home of its own, and a typed `~` path must expand against the HOST's home, never this
   * device's. Looked up when a `~` path needs it, not when the flow opens; only an answer is
   * kept, so a lookup that fails (the host was still connecting, the search timed out) or finds
   * nothing is asked again by the next `~` path instead of disabling `~` for good. Concurrent
   * callers share one search.
   */
  homeDirectory(): Promise<string | undefined> {
    if (this.knownHomeDirectory) return Promise.resolve(this.knownHomeDirectory);
    this.homeDirectoryLookup ??= this.suggestDirectories("~", { limit: 8 }).then(
      (paths) => {
        this.homeDirectoryLookup = undefined;
        this.knownHomeDirectory = homeFromTildeSearch(paths);
        return this.knownHomeDirectory;
      },
      () => {
        this.homeDirectoryLookup = undefined;
        return undefined;
      },
    );
    return this.homeDirectoryLookup;
  }

  /**
   * The folder behind a path and its project, as OpenCode's `location.get` reads it (the
   * path exactly as typed, symlinks and capitals included). Throws "Host is disconnected." or
   * "This folder no longer exists.".
   */
  async resolveProjectFolder(path: string): Promise<{ directory: string; projectID: string }> {
    if (!this.connected()) throw new Error("Host is disconnected.");
    if (path.startsWith("~")) {
      const home = await this.homeDirectory();
      if (home) path = expandHomePath(path, home);
    }
    let folder: { directory: string; projectID?: string } | null;
    try {
      folder = await this.api.folderLocation(path);
    } catch (error) {
      if (!isFolderMissingError(error)) throw error;
      folder = null;
    }
    if (!folder?.directory) throw new Error("This folder no longer exists.");
    return { directory: folder.directory, projectID: folder.projectID ?? "" };
  }

  /**
   * Add project → New directory: creates `name` in `parentPath` on the host (resolved first) and
   * returns the new folder's path. Throws "Enter a directory name" for an empty, "." / ".." or
   * slashed name, and the daemon's message when it refuses (e.g. it already exists).
   */
  async createProjectDirectory(parentPath: string, name: string): Promise<string> {
    const invalid = directoryNameError(name);
    if (invalid) throw new Error(invalid);
    const trimmed = name.trim();
    // The parent as OpenCode's `location.get` reads it (kept as typed), then the daemon's
    // `createDirectory` straight away.
    const parent = await this.resolveProjectFolder(parentPath);
    const transport = this.link.transport;
    const payload = await transport.createDirectory({ cwd: parent.directory, parentPath: ".", name: trimmed });
    if (payload.error || !payload.success) throw new Error(payload.error ?? "Unable to create directory");
    return joinDirectoryPath(parent.directory, trimmed);
  }

  /**
   * Adds (opens) a folder as a project: resolves it,
   * restores it if its project was hidden, and returns the folder to start a new session in.
   * OpenCode makes the project when the first session there is created.
   */
  async openProject(path: string): Promise<{ directory: string; projectID: string }> {
    const folder = await this.resolveProjectFolder(path);
    try {
      await this.unhideProject(folder);
    } finally {
      await this.refreshHiddenProjects().catch(() => {});
    }
    return folder;
  }

  // ---- notifications ----

  /**
   * A completion's reply text, as the daemon reads it for desktop notifications
   * (server push/opencode-push.ts): this execution's assistant text among the newest 10 messages,
   * found by the attention event's id (`evt_…`; its idle marker is `msg_…`). Undefined without an
   * event id or reply text, or when the read fails (the preview is optional).
   */
  async completionPreview(sessionID: string, eventID?: string, signal?: AbortSignal): Promise<string | undefined> {
    if (!eventID?.startsWith("evt_")) return undefined;
    try {
      const page = await this.api.listMessages(sessionID, { order: "desc", limit: 10 }, signal);
      return sessionAssistantPreview(page, eventID);
    } catch {
      return undefined;
    }
  }

  /**
   * The local notification for an attention event (`readSessionAttention(event)`), built as the
   * daemon builds the desktop one: "Session completed: <title or folder>" with the reply text as the
   * body (`completionPreview`), or the failure, permission or question text. Null for an unknown
   * session or an oversized payload. Which events to show (the session on screen, sub-agents,
   * repeats) is the caller's choice.
   */
  async sessionNotification(
    attention: SessionAttention,
    signal?: AbortSignal,
  ): Promise<{ title: string; body: string; data: { serverId: string; sessionID: string } } | null> {
    const session =
      this.session(attention.sessionID) ?? (await this.api.getSession(attention.sessionID, signal).catch(() => null));
    if (!session) return null;
    const assistantText =
      attention.type === "session.execution.succeeded"
        ? await this.completionPreview(attention.sessionID, attention.eventID, signal)
        : undefined;
    return buildSessionNotification({
      serverId: this.serverId() ?? this.id,
      attention,
      session: session as { title?: string; location?: { directory: string } },
      ...(assistantText ? { assistantText } : {}),
    });
  }

  /** "Mark as done" at the session's current execution boundary. A pinned chat is unpinned once the host accepts it; a Done mark that clears later does not re-pin it. */
  async markDone(sessionID: string): Promise<void> {
    const session = this.session(sessionID);
    if (!session) throw new ApiError("Unknown session.", 404);
    if (!this.doneSupported()) throw new ApiError("This host does not support Mark as done.", 400);
    if (this.pendingDone().has(sessionID)) return;
    const stay = sessionDoneStay(session);
    this.pendingDone.update((map) => new Map(map).set(sessionID, { stay, accepted: false, acceptedAt: null }));
    try {
      await this.api.applyMark(sessionID, { op: "done.set", stay });
    } catch (error) {
      this.clearPendingDone(sessionID);
      throw error;
    }
    const entry = this.pendingDone().get(sessionID);
    if (entry?.stay === stay) this.pendingDone.update((map) => new Map(map).set(sessionID, { ...entry, accepted: true, acceptedAt: Date.now() }));
    if (this.sessionPinnedAt(sessionID) !== null) await this.setPin(sessionID, false);
  }
}

const EMPTY: readonly never[] = Object.freeze([]) as readonly never[];

/** The value `map` holds for `key`, created and kept on first use. */
function perSession<V>(map: Map<string, V>, key: string, create: () => V): V {
  let value = map.get(key);
  if (value === undefined) map.set(key, (value = create()));
  return value;
}

/** A host's not-found answer reads as null; any other failure still throws. */
function nullIfNotFound(error: unknown): null {
  if (isNotFound(error)) return null;
  throw error;
}
const EMPTY_SET: ReadonlySet<never> = new Set<never>();

function groupBySession<Row extends { sessionID: string }>(rows: readonly Row[]): ReadonlyMap<string, readonly Row[]> {
  const groups = new Map<string, Row[]>();
  for (const row of rows) groups.set(row.sessionID, [...(groups.get(row.sessionID) ?? []), row]);
  return groups;
}
