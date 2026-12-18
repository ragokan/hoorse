// The Work model of one root session: its record (from session metadata), the Attention rows (the
// session's own, plus its subagents' pending permissions and human forms), the links, and the live
// `work.state` polled only while a placement shows it. Optimistic needs.resolve through
// `annotations.apply`, restored with a toast on failure. A subagent has no Work card: its model is empty,
// and what its record holds is not read.
//   Contract: ~/.local/state/hoorse/work-card/INTERFACES.md §6
//
// The model is cached per host and session for the life of the app, but whichever component or effect
// first asks for it is the owner of everything the model creates with `computed()`, and NSH disposes
// that when the owner re-runs or unmounts: a disposed computed answers its last value for good, so the
// card (and its button) would stay hidden, or stay shown, for that chat until the app restarted. The
// model therefore keeps state in signals (they live as long as they are referenced) and derives it in
// plain accessors; a component that wants a memo of one makes it in its own body (`useWorkSummary`,
// `WorkBody`).
import { signal, untracked, type Accessor } from "nsh";
import { trustme } from "#trustme";
import { GH_NOTE, readWork, type WorkLink, type WorkRecord, type WorkStateResponse } from "@hoorse/protocol/work";
import { errorMessage, isParentQuestion, type FormInfo, type HostStore, type MessageInfo, type SessionInfo } from "../../core";
import { hostAutomations } from "../../core/ext";
import { hostHasPermission } from "../../core/ext/daemon";
import { toast } from "../../ui";
import { sessionAutomations, type WorkAutomation } from "./automations";
import { collectNeeds, needKey, type FailedRun, type Need, type NeedSession } from "./needs";

/** How often `work.state` polls while a placement shows the card. */
export const WORK_STATE_POLL_MS = 30_000;
/**
 * The first wait before a failed `work.state` read is tried again (it doubles up to the poll interval).
 * The plugin answers `rpc.unavailable` while OpenCode restarts, and a repository-only session has nothing
 * else to read it again.
 */
export const WORK_STATE_RETRY_MS = 2_000;
/** Reads tried again on their own after a failure; a later observation or poll starts over. */
const WORK_STATE_RETRIES = 5;

/** What the user did with a needs_user item on this device, so its transcript block can say so once it is resolved. */
export type NeedOutcome = { kind: "resolved" } | { kind: "answered"; text: string };

/** A needs_user item as the resolve and answer calls need it: the transcript block builds one from its tool call. */
export interface NeedTarget {
  sessionID: string;
  needID?: string;
  title: string;
  kind?: Need["kind"];
}

/** The transcript block's view of one item: open (with the buttons when the user may use them) or resolved. */
export type NeedStatus = { kind: "open"; respond: boolean } | { kind: "resolved"; outcome?: NeedOutcome };

/** The answers a device remembers per session, newest last: enough for the blocks a chat still shows. */
const OUTCOMES_KEPT = 50;
const ANSWER_KEPT_CHARS = 200;

/** The user's answer as the session reads it: the item it answers, then the text. */
export function answerText(title: string, answer: string): string {
  return `Re: "${title}" — ${answer.trim()}`;
}

export interface WorkModel {
  /** The session's Work record (readWork on its metadata), or null. */
  record: Accessor<WorkRecord | null>;
  /** Attention rows of the session and its subagents' pending permissions and human forms, oldest first, minus optimistically resolved ones. */
  needs: Accessor<Need[]>;
  /** The record's links, each parent followed by its nested children. */
  links: Accessor<WorkLink[]>;
  /** The last `work.state` answer (kept through failures), or null before the first. */
  state: Accessor<WorkStateResponse | null>;
  /** The last `work.state` read failed and an older good answer is what the card shows; it is read again shortly. */
  stale: Accessor<boolean>;
  /** GH_NOTE[gh] when gh is missing or signed out. */
  ghNote: Accessor<string | null>;
  /**
   * What is scheduled for the session, soonest first: the automations it created, the ones that prompt it (a "wake me in 5 minutes", a Claude
   * resume) and its subagents', from the host's list (read while `useWorkSummary` holds it). None for a subagent and in the household build.
   */
  automations: Accessor<WorkAutomation[]>;
  /** needs.length. */
  count: Accessor<number>;
  /** Needs, links, a repository or something scheduled to show. */
  hasContent: Accessor<boolean>;
  /** Dismiss a needs_user item: removes it at once, restores it and shows a toast if the call fails. */
  resolve(need: NeedTarget): Promise<void>;
  /**
   * Answer a needs_user item: `text` goes to the session as the user's own prompt, referencing the item, and only once
   * that is sent the item resolves (as an answer, so the agent gets no resolved note on top). A failed prompt throws and
   * leaves the item open.
   */
  answer(need: NeedTarget, text: string): Promise<void>;
  /** The user may resolve and answer: they hold `session.write` on a connected host. A viewer's card has no buttons. */
  canRespond: Accessor<boolean>;
  /** An item's state for its transcript block; undefined while it can't be told (a subagent, a session not read yet). */
  status(needID: string): NeedStatus | undefined;
  /** Reads `work.state` now; keeps the last answer on failure. */
  refresh(): Promise<void>;
  /** Marks a placement as showing the card; returns its release. Polls every 30 s while any shows, reads once on first show. */
  show(): () => void;
  /** Whether some placement currently shows the card. */
  visible: Accessor<boolean>;
  /**
   * The body of an effect (call inside `effect()`): reads the session and the record's links,
   * reads `work.state` when the links change, when it was never read, and when the last read is older than
   * a poll interval, and makes sure a failed run's idle message is read once per execution. When the session's run
   * ends it reads the host's automations again (an agent may have scheduled one; OpenCode publishes no event for it).
   * Reads nothing for a subagent. Returns no cleanup of its own (the effect owns its reruns).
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
  /** First wait before a failed read is tried again (default WORK_STATE_RETRY_MS; tests shorten it). */
  retryMs?: number;
}

/** `fn` of its last input: runs again only when the input is a different one. A plain function, so no owner can dispose it. */
function lastOf<In, Out>(fn: (input: In) => Out): (input: In) => Out {
  let seen = false;
  let last: In;
  let out: Out;
  return (input) => {
    if (!seen || input !== last) {
      out = fn(input);
      last = input;
      seen = true;
    }
    return out;
  };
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
  const retryMs = options.retryMs ?? WORK_STATE_RETRY_MS;
  const keptName = `work:${sessionId}`;
  /** needs_user keys resolved optimistically, awaiting the metadata event or read. */
  const resolved = signal<ReadonlySet<string>>(new Set());
  /** The failed-run read of the session while its timeline is not loaded, by execution boundary. */
  const runRead = signal<{ boundary: string; run: FailedRun | null } | null>(null);
  /** The last good `work.state` answer of this session: only an answer replaces it. */
  const state = signal<WorkStateResponse | null>(null);
  /** The last read failed (an answer is stale only when there is an older one to show: `stale`). */
  const failedRead = signal(false);
  // What the device kept of the last answer: shown, dimmed as old, while the host is away or until it answers.
  void host.kept<WorkStateResponse>(keptName).then((value) => {
    if (value && !disposed && untracked(state) === null) state.set(staleState(value));
  });
  /** What the user did with each item, by id: kept on this device (`work-outcomes:<session>`). */
  const outcomes = signal<Readonly<Record<string, NeedOutcome>>>({});
  const outcomesName = `work-outcomes:${sessionId}`;
  void host.kept<Record<string, NeedOutcome>>(outcomesName).then((value) => {
    if (value && !disposed) outcomes.set({ ...value, ...untracked(outcomes) });
  });
  const shows = signal(0);
  let inFlight: Promise<void> | null = null;
  let timer: ReturnType<typeof setInterval> | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  /** When the last good answer came and when a read last started (ms), and the reads that failed in a row. */
  let readAt = 0;
  let attemptAt = 0;
  let failures = 0;
  let disposed = false;

  // Derived by plain functions, not `computed()`: see the note at the top of this file.
  const listed = () => host.session(sessionId);
  /** Only a root session has a Work card; a session the catalog does not list yet counts as one. */
  const subagent = () => listed()?.parentID !== undefined;
  const session = (): SessionInfo | undefined => (subagent() ? undefined : listed());
  const recordOf = lastOf((info: SessionInfo | undefined) => (info ? readWork(info) : null));
  const linksOf = lastOf((work: WorkRecord | null) => orderLinks(work?.links ?? []));
  const record = (): WorkRecord | null => recordOf(session());
  const needs = (): Need[] => {
    const own = session();
    if (!own) return [];
    const timeline = host.timeline(own.id);
    const messages = timeline && timeline.state() !== "loading" ? timeline.messages() : [];
    const loaded = failedFromMessages(messages);
    const read = runRead();
    const error = loaded !== undefined ? loaded : read && read.boundary === executionBoundary(own) ? read.run : null;
    const skip = resolved();
    // What only the user can answer in a subagent, grandchildren included: its permissions and human forms.
    const subagents: NeedSession[] = host
      .descendants([own])
      .filter((member) => member.id !== own.id)
      .map((member) => ({
        session: member,
        permissions: host.sessionPermissions(member.id),
        forms: humanForms(member, host.sessionForms(member.id)),
      }));
    const raw = collectNeeds(
      {
        session: own,
        permissions: host.sessionPermissions(own.id),
        forms: host.sessionForms(own.id),
        // The error row clears as soon as the next run starts (the outcome stays "failed" while busy).
        ...(isFailedIdle(host, own) ? { error } : {}),
      },
      subagents,
    );
    return skip.size === 0 ? raw : raw.filter((need) => !skip.has(needKey(need)));
  };
  const links = (): WorkLink[] => linksOf(record());
  // The host's one list of automations, filtered to this session's (a Claude resume, a timer, a subagent's watcher are all in it).
  const automations = (): WorkAutomation[] => {
    const own = session();
    if (trustme !== null || !own) return [];
    const list = hostAutomations(host).list().data();
    if (!list?.length) return [];
    return sessionAutomations(list, own.id, () => new Set(host.descendants([own]).map((member) => member.id)));
  };
  // What blocks the agent: a needs_user item is read in the Attention section, with no badge.
  const count = (): number => needs().filter((need) => need.kind !== "needs_user").length;
  // The cheap answers first: with links or a repository the needs (and the subagents') are not read at all.
  const hasContent = (): boolean =>
    !subagent() && (links().length > 0 || (state()?.repo ?? null) !== null || automations().length > 0 || count() > 0);
  const gh = () => state()?.gh;
  const ghNote = (): string | null => {
    const status = gh();
    return status && status !== "ok" ? GH_NOTE[status] : null;
  };
  const visible = () => shows() > 0;
  const stale = (): boolean => failedRead() && state() !== null;

  const answered = (answer: unknown): void => {
    if (disposed || !answer || typeof answer !== "object") return failed();
    const next = answer as WorkStateResponse;
    state.set(next);
    failedRead.set(false);
    readAt = Date.now();
    failures = 0;
    // A session with nothing to show (most of them) keeps nothing.
    if (Object.keys(next.links).length > 0 || next.repo) host.keep(keptName, next);
  };
  /** A failed read keeps the last good answer, marks it stale and tries again, a few times with growing waits. */
  const failed = (): void => {
    failedRead.set(true);
    if (disposed || retryTimer !== undefined || failures >= WORK_STATE_RETRIES) return;
    const wait = Math.min(retryMs * 2 ** failures, pollMs);
    failures += 1;
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      void refresh();
    }, wait);
  };

  const refresh = (): Promise<void> => {
    if (inFlight) return inFlight;
    if (!host.connected() || subagent()) return Promise.resolve();
    attemptAt = Date.now();
    const request = host.api
      .workState(sessionId)
      .then(answered)
      .catch(failed)
      .finally(() => {
        if (inFlight === request) inFlight = null;
      });
    inFlight = request;
    return request;
  };

  /** Reads the failing session's last idle message once per execution boundary (a loaded transcript answers directly). */
  const readFailure = (own: SessionInfo, loaded: FailedRun | null | undefined): void => {
    const boundary = executionBoundary(own);
    if (untracked(runRead)?.boundary === boundary) return;
    const remember = (run: FailedRun | null) => {
      if (!disposed) runRead.set({ boundary, run });
    };
    if (loaded !== undefined) {
      remember(loaded);
      return;
    }
    host.api
      .listMessages(own.id, { limit: 1, order: "desc", type: "idle" })
      .then((page) => remember(idleFailure(page)))
      .catch(() => {
        // A failed read leaves the row out until the next observation.
      });
  };

  /** Follows the session's failed run (tracked: its timeline and its outcome). */
  const watchFailures = (): void => {
    const own = session();
    if (!own || !isFailedIdle(host, own)) return;
    const timeline = host.timeline(own.id);
    if (timeline?.state() === "loading") return;
    const loaded = timeline ? untracked(() => failedFromMessages(timeline.messages())) : undefined;
    untracked(() => readFailure(own, loaded));
  };

  /**
   * Reads `work.state` when first observed (so a repository-only session knows it has content), whenever
   * the record's links change, and when the last good answer is older than a poll interval (a chat opened
   * again later); a session that was never read is asked again after each failure, not once for the app's
   * life. Polls on its own only while some placement shows the card.
   */
  let lastLinks = "";
  /** When the session's last run ended, as the last observation saw it: a later one reads the automations again. */
  let lastIdle: number | null | undefined;
  const due = (): boolean => {
    const now = Date.now();
    return readAt === 0 ? now - attemptAt >= retryMs : now - readAt >= pollMs;
  };
  const observe = (): void => {
    if (subagent()) return;
    const key = linkKey(links());
    const online = host.connected();
    watchFailures();
    if (online && (key !== lastLinks || due())) void refresh();
    lastLinks = key;
    const idle = session()?.time.idle ?? null;
    // A read nobody holds only marks the list stale, and the next one to hold it reads.
    if (trustme === null && lastIdle !== undefined && idle !== lastIdle) void hostAutomations(host).list().refresh();
    lastIdle = idle;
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

  const canRespond = (): boolean => hostHasPermission(host, "session.write");
  const remember = (needID: string, outcome: NeedOutcome | null): void => {
    const next = { ...untracked(outcomes) };
    delete next[needID];
    if (outcome) next[needID] = outcome.kind === "answered" ? { kind: "answered", text: outcome.text.slice(0, ANSWER_KEPT_CHARS) } : outcome;
    const ids = Object.keys(next);
    for (const id of ids.slice(0, Math.max(0, ids.length - OUTCOMES_KEPT))) delete next[id];
    outcomes.set(next);
    host.keep(outcomesName, next);
  };
  const status = (needID: string): NeedStatus | undefined => {
    if (!session()) return undefined;
    const open = (record()?.needs ?? []).some((need) => need.id === needID) && !resolved().has(needKey({ sessionID: sessionId, needID }));
    if (open) return { kind: "open", respond: canRespond() };
    // This device's own outcome first (it may hold the answer's text); else the record's, which every device reads: only the user's resolve reads "by you".
    const outcome = outcomes()[needID] ?? (record()?.resolved?.some((entry) => entry.id === needID && entry.by === "user") ? ({ kind: "resolved" } as const) : undefined);
    return outcome ? { kind: "resolved", outcome } : { kind: "resolved" };
  };

  const resolveItem = async (need: NeedTarget, answered: boolean): Promise<void> => {
    if ((need.kind !== undefined && need.kind !== "needs_user") || need.needID === undefined || !canRespond()) return;
    const needID = need.needID;
    const key = needKey(need);
    const add = (set: ReadonlySet<string>, value: string) => new Set([...set, value]);
    const drop = (set: ReadonlySet<string>, value: string) => {
      if (!set.has(value)) return set;
      const next = new Set(set);
      next.delete(value);
      return next;
    };
    resolved.set(add(untracked(resolved), key));
    if (!answered) remember(needID, { kind: "resolved" });
    try {
      await host.api.rpc("annotations.apply", { sessionID: need.sessionID, ops: [{ op: "needs.resolve", id: needID, ...(answered ? { answered: true } : {}) }] });
    } catch (error) {
      if (disposed) return;
      resolved.set(drop(untracked(resolved), key));
      remember(needID, null);
      toast.error(errorMessage(error));
    }
  };
  const resolve = (need: NeedTarget): Promise<void> => resolveItem(need, false);

  const answer = async (need: NeedTarget, text: string): Promise<void> => {
    const body = text.trim();
    if (!body || need.needID === undefined || !canRespond()) return;
    // The user typed it: a user message of the session through OpenCode's own prompt route. A failure throws before the
    // item is touched, so it stays open and the caller shows the error.
    await host.sendPrompt(need.sessionID, { text: answerText(need.title, body) });
    remember(need.needID, { kind: "answered", text: body });
    await resolveItem(need, true);
  };

  return { record, needs, links, state, stale, ghNote, automations, count, hasContent, resolve, answer, canRespond, status, refresh, show, visible, observe };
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
  stale: () => false,
  ghNote: () => null,
  automations: () => [],
  count: () => 0,
  hasContent: () => false,
  resolve: async () => {},
  answer: async () => {},
  canRespond: () => false,
  status: () => undefined,
  refresh: async () => {},
  show: () => () => {},
  visible: () => false,
  observe: () => {},
};

/** The no-op model for a missing host. */
export function emptyWorkModel(): WorkModel {
  return EMPTY_WORK_MODEL;
}

