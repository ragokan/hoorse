// The Work model of one session: its record (from session metadata), the Needs you rows gathered
// from the session family, the links, and the live `work.state` polled only while a placement shows
// it. Optimistic needs.resolve through `annotations.apply`, restored with a toast on failure.
//   Contract: ~/.local/state/hoorse/work-card/INTERFACES.md §6
import { computed, signal, untracked, type Accessor } from "nsh";
import { GH_NOTE, readWork, type WorkLink, type WorkRecord, type WorkStateResponse } from "@hoorse/protocol/work";
import { errorMessage, isParentQuestion, type FormInfo, type HostStore, type MessageInfo, type SessionInfo } from "../../core";
import { toast } from "../../ui";
import { collectNeeds, isDismissible, needKey, type FailedRun, type Need, type NeedSession } from "./needs";

/** How often `work.state` polls while a placement shows the card. */
export const WORK_STATE_POLL_MS = 30_000;

export interface WorkModel {
  /** The session's Work record (readWork on its metadata), or null. */
  record: Accessor<WorkRecord | null>;
  /** Needs you rows of the session and its native descendants, oldest first, minus optimistically resolved ones. */
  needs: Accessor<Need[]>;
  /** The record's links, each parent followed by its nested children. */
  links: Accessor<WorkLink[]>;
  /** The last `work.state` answer (kept through failures), or null before the first. */
  state: Accessor<WorkStateResponse | null>;
  /** GH_NOTE[gh] when gh is missing or signed out. */
  ghNote: Accessor<string | null>;
  /** needs.length. */
  count: Accessor<number>;
  /** Needs, links or a repository to show. */
  hasContent: Accessor<boolean>;
  /** Dismiss a needs_user item: removes it at once, restores it and shows a toast if the call fails. */
  resolve(need: Need): Promise<void>;
  /** Reads `work.state` now; keeps the last answer on failure. */
  refresh(): Promise<void>;
  /** Marks a placement as showing the card; returns its release. Polls every 30 s while any shows, reads once on first show. */
  show(): () => void;
  /** Whether some placement currently shows the card. */
  visible: Accessor<boolean>;
  /**
   * The body of an effect (call inside `effect()`): reads the session family and the record's links,
   * refetches `work.state` when the links change, and makes sure a failed run's idle message is read
   * once per execution. Returns no cleanup of its own (the effect owns its reruns).
   */
  observe(): void;
}

function linkKey(links: readonly WorkLink[]): string {
  return links.map((link) => [link.ref, link.kind, link.parent ?? "", link.title].join("\0")).join("\n");
}

/** The record's links, each root in record order followed by its nested children (a cycle or orphan is a root). */
export function orderLinks(links: readonly WorkLink[]): WorkLink[] {
  const byParent = new Map<string, WorkLink[]>();
  const refs = new Set(links.map((link) => link.ref));
  for (const link of links) {
    if (!link.parent || link.parent === link.ref || !refs.has(link.parent)) continue;
    const list = byParent.get(link.parent);
    if (list) list.push(link);
    else byParent.set(link.parent, [link]);
  }
  const out: WorkLink[] = [];
  const seen = new Set<string>();
  const visit = (link: WorkLink) => {
    if (seen.has(link.ref)) return;
    seen.add(link.ref);
    out.push(link);
    for (const child of byParent.get(link.ref) ?? []) visit(child);
  };
  for (const link of links) {
    if (link.parent && link.parent !== link.ref && refs.has(link.parent)) continue;
    visit(link);
  }
  for (const link of links) visit(link);
  return out;
}

/** The last run's failed idle message in a loaded transcript, or undefined while it cannot be told. */
export function failedFromMessages(messages: readonly MessageInfo[]): FailedRun | null | undefined {
  if (messages.length === 0) return undefined;
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!;
    if (message.type === "idle") {
      if (message.outcome !== "failed") return null;
      const text = message.error?.message?.trim();
      return { message: text || "Execution failed", messageID: message.id, since: message.time.created };
    }
    if (message.type === "user" || message.type === "assistant") return null;
  }
  return null;
}

/** Pending forms a person answers: a native child's routed question goes to its parent agent, not to the user. */
function humanForms(session: SessionInfo, forms: readonly FormInfo[]): readonly FormInfo[] {
  return forms.filter((form) => !(session.parentID && isParentQuestion(form)));
}

function idleFailure(page: { data: readonly MessageInfo[] } | undefined): FailedRun | null {
  const idle = page?.data?.[0];
  if (!idle || idle.type !== "idle" || idle.outcome !== "failed") return null;
  const text = idle.error?.message?.trim();
  return { message: text || "Execution failed", messageID: idle.id, since: idle.time.created };
}

export interface WorkModelOptions {
  /** Poll interval while shown (default WORK_STATE_POLL_MS; tests shorten it). */
  pollMs?: number;
}

const models = new WeakMap<HostStore, Map<string, WorkModel>>();

/** The shared model of `host` and `sessionId` (one per pair). */
export function workModel(host: HostStore, sessionId: string, options: WorkModelOptions = {}): WorkModel {
  let bySession = models.get(host);
  if (!bySession) {
    bySession = new Map();
    models.set(host, bySession);
  }
  const existing = bySession.get(sessionId);
  if (existing) return existing;
  const model = createWorkModel(host, sessionId, options);
  bySession.set(sessionId, model);
  return model;
}
function createWorkModel(host: HostStore, sessionId: string, options: WorkModelOptions): WorkModel {
  const pollMs = options.pollMs ?? WORK_STATE_POLL_MS;
  const keptName = `work:${sessionId}`;
  /** needs_user keys resolved optimistically, awaiting the metadata event or read. */
  const resolved = signal<ReadonlySet<string>>(new Set());
  /** Failed-run reads of descendants (and of sessions without a loaded timeline), by session id and execution boundary. */
  const failedReads = signal<ReadonlyMap<string, { boundary: string; run: FailedRun | null }>>(new Map());
  const state = signal<WorkStateResponse | null>(null);
  // What the device kept of the last answer: shown, dimmed as old, while the host is away or until it answers.
  void host.kept<WorkStateResponse>(keptName).then((value) => {
    if (value && !disposed && untracked(state) === null) state.set(staleState(value));
  });
  const shows = signal(0);
  let inFlight: Promise<void> | null = null;
  let timer: ReturnType<typeof setInterval> | undefined;
  let disposed = false;

  const session = () => host.session(sessionId);
  const record = computed<WorkRecord | null>(() => {
    const info = session();
    return info ? readWork(info) : null;
  });
  const members = computed<NeedSession[]>(() => {
    const info = session();
    if (!info) return [];
    const family = host.descendants([info]);
    const reads = failedReads();
    return family.map((member) => {
      const timeline = host.timeline(member.id);
      const messages = timeline && timeline.state() !== "loading" ? timeline.messages() : [];
      const loaded = failedFromMessages(messages);
      const read = reads.get(member.id);
      const boundary = executionBoundary(member);
      const error = loaded !== undefined ? loaded : read && read.boundary === boundary ? read.run : null;
      return {
        session: member,
        permissions: host.sessionPermissions(member.id),
        forms: humanForms(member, host.sessionForms(member.id)),
        // The error row clears as soon as the next run starts (the outcome stays "failed" while busy).
        ...(isFailedIdle(host, member) ? { error } : {}),
      };
    });
  });
  const rawNeeds = computed(() => collectNeeds({ sessionID: sessionId, members: members() }));
  const needs = computed<Need[]>(() => {
    const skip = resolved();
    return skip.size === 0 ? rawNeeds() : rawNeeds().filter((need) => !skip.has(needKey(need)));
  });
  const links = computed(() => orderLinks(record()?.links ?? []));
  const count = computed(() => needs().length);
  const stateRepo = computed(() => state()?.repo ?? null);
  const hasContent = computed(() => count() > 0 || links().length > 0 || stateRepo() !== null);
  const gh = computed(() => state()?.gh);
  const ghNote = computed<string | null>(() => {
    const status = gh();
    return status && status !== "ok" ? GH_NOTE[status] : null;
  });
  const visible = computed(() => shows() > 0);

  const refresh = (): Promise<void> => {
    if (inFlight) return inFlight;
    if (!host.connected()) return Promise.resolve();
    const request = host.api
      .workState(sessionId)
      .then((answer) => {
        if (!disposed && answer && typeof answer === "object") {
          state.set(answer);
          // A session with nothing to show (most of them) keeps nothing.
          if (Object.keys(answer.links).length > 0 || answer.repo) host.keep(keptName, answer);
        }
      })
      .catch(() => {
        // Keep the last answer on failure.
      })
      .finally(() => {
        if (inFlight === request) inFlight = null;
      });
    inFlight = request;
    return request;
  };

  /** Reads the failing session's last idle message once per execution boundary (a loaded transcript answers directly). */
  const readFailure = (member: SessionInfo, loaded: FailedRun | null | undefined): void => {
    const boundary = executionBoundary(member);
    const reads = untracked(failedReads);
    if (reads.get(member.id)?.boundary === boundary) return;
    const remember = (run: FailedRun | null) => {
      if (disposed) return;
      const next = new Map(untracked(failedReads));
      next.set(member.id, { boundary, run });
      failedReads.set(next);
    };
    if (loaded !== undefined) {
      remember(loaded);
      return;
    }
    host.api
      .listMessages(member.id, { limit: 1, order: "desc", type: "idle" })
      .then((page) => remember(idleFailure(page)))
      .catch(() => {
        // A failed read leaves the row out until the next observation.
      });
  };

  /** Follows the session family's failed runs (tracked: descendants, their timelines and their outcomes). */
  const watchFailures = (): void => {
    const info = session();
    if (!info) return;
    for (const member of host.descendants([info])) {
      if (!isFailedIdle(host, member)) continue;
      const timeline = host.timeline(member.id);
      if (timeline?.state() === "loading") continue;
      const loaded = timeline ? untracked(() => failedFromMessages(timeline.messages())) : undefined;
      untracked(() => readFailure(member, loaded));
    }
  };

  /**
   * Reads `work.state` once when first observed (so a repository-only session knows it has content)
   * and again whenever the record's links change; polls only while some placement shows the card.
   */
  let lastLinks = "";
  let loaded = false;
  const observe = (): void => {
    const key = linkKey(links());
    const online = host.connected();
    watchFailures();
    if (online && (!loaded || key !== lastLinks)) {
      loaded = true;
      void refresh();
    }
    lastLinks = key;
  };

  const show = (): (() => void) => {
    const before = untracked(shows);
    shows.set(before + 1);
    if (before === 0) {
      void refresh();
      timer = setInterval(() => void refresh(), pollMs);
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const now = untracked(shows);
      shows.set(Math.max(0, now - 1));
      if (now <= 1 && timer !== undefined) {
        clearInterval(timer);
        timer = undefined;
      }
    };
  };

  const resolve = async (need: Need): Promise<void> => {
    if (!isDismissible(need) || need.needID === undefined) return;
    const key = needKey(need);
    const add = (set: ReadonlySet<string>, value: string) => new Set([...set, value]);
    const drop = (set: ReadonlySet<string>, value: string) => {
      if (!set.has(value)) return set;
      const next = new Set(set);
      next.delete(value);
      return next;
    };
    resolved.set(add(untracked(resolved), key));
    try {
      await host.api.rpc("annotations.apply", { sessionID: need.sessionID, ops: [{ op: "needs.resolve", id: need.needID }] });
    } catch (error) {
      if (disposed) return;
      resolved.set(drop(untracked(resolved), key));
      toast.error(errorMessage(error));
    }
  };

  return { record, needs, links, state, ghNote, count, hasContent, resolve, refresh, show, visible, observe };
}

/** A kept answer as old: every link marked stale (the card dims its status). */
function staleState(answer: WorkStateResponse): WorkStateResponse {
  return { ...answer, links: Object.fromEntries(Object.entries(answer.links).map(([ref, link]) => [ref, { ...link, stale: true }])) };
}

function executionBoundary(session: SessionInfo): string {
  return JSON.stringify([session.outcome ?? "", session.time.busy ?? null, session.time.idle ?? null]);
}

/** Whether the session's last run stopped on an error and no new run has started since. */
function isFailedIdle(host: HostStore, session: SessionInfo): boolean {
  if (session.outcome !== "failed") return false;
  const status = host.sessionStatus(session.id);
  return status === undefined || status.type === "idle";
}


/** A model of a session there is no host for: nothing to show. */
const EMPTY_WORK_MODEL: WorkModel = {
  record: () => null,
  needs: () => [],
  links: () => [],
  state: () => null,
  ghNote: () => null,
  count: () => 0,
  hasContent: () => false,
  resolve: async () => {},
  refresh: async () => {},
  show: () => () => {},
  visible: () => false,
  observe: () => {},
};

/** The no-op model for a missing host. */
export function emptyWorkModel(): WorkModel {
  return EMPTY_WORK_MODEL;
}

