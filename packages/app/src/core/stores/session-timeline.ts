// One open session's timeline: the latest 20 messages first, older pages on demand (like the
// app), live events applied through the reducer (streaming text/reasoning/tool deltas included),
// and display rows/stream items derived with per-message memoization.
import { batch, signal, untracked, type Accessor } from "nsh";
import { errorMessage, isConnectionEnded, isNotFound, type Page } from "../api";
import { isOpenCodeUnavailableOrStarting } from "../model/host-availability";
import { keepMediaBytes } from "../media";
import { sameValue } from "../same-value";
import type { EventFrame } from "../transport";
import type { AssistantContent, AssistantMessage, IdleMessage, InboxItem, MessageInfo, OpenCodeEvent, SessionInfo, SessionStatus } from "../types";
import {
  EMPTY_TIMELINE,
  admitInboxItem,
  applySessionEvent,
  eventSessionID,
  hasOpenTools,
  prependOlder,
  replaceLatest,
  type TimelineState,
} from "../model/reducer";
import { executionTurns, inboxSender, type ChatRow, type ChatStreamSnapshot } from "../model/rows";
import { createNativeHistoryStream } from "../model/history-placeholders";
import { forkBefore, MAX_MESSAGE_PAGE } from "../model/fork";
import { backgroundCommandWait, blockingCommand, type BlockingCommand } from "../model/background-command";
import { latestRewindTarget } from "../model/rewind";
import { resolveTimelineSyncState, type SyncCause, type TimelineSyncState } from "../model/sync-status";
import type { FormInfo, PermissionRequest } from "../types";
import type { HostStore } from "./host-store";
import { isSettledPage, type CachedSession } from "../cache/tail-store";
import { heldTextOnPage, lacking, type HeldText } from "./inflight-text";

export const MESSAGE_PAGE_SIZE = 20;

/** How far a read goes back to a scrolled-up reader's messages (`readBack`): at most 500 newer ones. */
const READ_BACK_PAGE_SIZE = 50;
const READ_BACK_PAGES = 10;
/** The message JSON a chat no screen shows keeps at most (`SessionTimeline.setAway`), beyond what it always keeps. */
export const AWAY_CHARS = 512 * 1024;
const EMPTY_CHAT_STREAM: ChatStreamSnapshot = { items: [], head: [], running: false, turnId: null };

/**
 * The inbox's messages queued for delivery, which the chat shows once they are delivered: the user's
 * prompts (@opencode/client `session.pending.status` is "queued") and other agents' messages. Steering
 * input is not one, nor are the system's notes, which show no row.
 */
export function queuedPromptIDs(pending: readonly InboxItem[]): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const item of pending) if (item.delivery === "queue" && (item.type === "user" || inboxSender(item) !== undefined)) ids.add(item.id);
  return ids;
}

const NO_IDS: ReadonlySet<string> = new Set();

/**
 * Steers a turn ended without: Stop, Deny or Dismiss leaves one in the inbox, and the next prompt would
 * silently deliver it first. One admitted before the last `idle` record is no longer on its way.
 */
function unsentSteerIDs(messages: readonly MessageInfo[], pending: readonly InboxItem[]): ReadonlySet<string> {
  if (!pending.some((item) => item.type === "user" && item.delivery === "steer")) return NO_IDS;
  const ended = messages.findLast((message) => message.type === "idle")?.time.created;
  if (ended === undefined) return NO_IDS;
  const ids = new Set<string>();
  for (const item of pending) if (item.type === "user" && item.delivery === "steer" && item.time.created <= ended) ids.add(item.id);
  return ids;
}

/** `messageIDs` of a state: every loaded message but the undelivered prompts. */
function visibleIDs(state: TimelineState): string[] {
  return sentMessages(state.messages, state.pending).map((message) => message.id);
}

/** Messages without the queued and unsent prompts core materializes; the same array when none are. */
function sentMessages(messages: readonly MessageInfo[], pending: readonly InboxItem[]): readonly MessageInfo[] {
  if (pending.length === 0) return messages;
  const queued = queuedPromptIDs(pending);
  const unsent = unsentSteerIDs(messages, pending);
  if (!queued.size && !unsent.size) return messages;
  const visible = messages.filter((message) => !queued.has(message.id) && !unsent.has(message.id));
  return visible.length === messages.length ? messages : visible;
}

export type TimelinePhase = "loading" | "ready" | "error";

/**
 * OpenCode reads a started reasoning part as "" until its end persists it (docs/timeline-sync.md,
 * "Snapshot recovery"), so a page holds none of an open part's text. A part read empty takes the
 * text this client holds for it from `held` (what the chat showed, on an unbroken stream:
 * inflight-text.ts restores it into the page). One still read empty takes the text this client
 * received (`restoreHeld`).
 */
function restoreOpenReasoning(page: readonly MessageInfo[], held: readonly MessageInfo[]): readonly MessageInfo[] {
  const before = new Map(held.map((message) => [message.id, message] as const));
  return page.map((message): MessageInfo => {
    const open = streamTarget(message, "reasoning");
    if (!open || open.text !== "" || message.type !== "assistant") return message;
    const kept = streamTarget(before.get(message.id), "reasoning");
    if (!kept?.text || kept.ordinal !== open.ordinal) return message;
    const content = message.content.map((part, at) => (at === open.at && part.type === "reasoning" ? { ...part, text: kept.text } : part));
    return { ...message, content };
  });
}

type StreamKind = "text" | "reasoning";

/**
 * The text this client received for a message's in-flight text or reasoning part (Hoorse's
 * inflight-text.ts `Held`): the last one of its kind, the part OpenCode's reducers stream into.
 */
interface HeldPart extends HeldText {
  /**
   * The part's place among its message's parts of its kind: the events' `ordinal`, else the place
   * the reducer gives it (a start: after the parts the stream started; -1: the part the reducer
   * edits, when the message held none).
   */
  ordinal: number;
}

/** The text or reasoning part a stream event concerns, as `hold` resolves it. */
interface StreamPart {
  messageID: string;
  kind: StreamKind;
  phase: "started" | "delta" | "ended";
  ordinal: number;
}

const STREAM_EVENT = /^session\.(text|reasoning)\.(started|delta|ended)$/;

/**
 * Forgets what the parts are known to show of their held text (HeldText.verified). Whatever
 * else writes a part calls this, wherever it writes it: a page read (load, its restoreHeld
 * and the buffered replay), an ended text (hold), a seeded kept page (seedKept), the older
 * page's prepend (loadOlder; Default's held-cursor rebuild in loadOlderMessages, 7ce2a7b2e0).
 * The next delta of each part then compares in full once. A new timeline has nothing verified.
 */
function unverifyHeld(held: ReadonlyMap<string, HeldPart>) {
  for (const part of held.values()) part.verified = 0;
}

function heldKey(messageID: string, kind: StreamKind) {
  return `${messageID}\n${kind}`;
}

function partKey(messageID: string, kind: StreamKind, ordinal: number) {
  return `${messageID}\n${kind}\n${ordinal}`;
}

/** The newest loaded message with an id (an in-flight reply is at the end). */
function findMessage(messages: readonly MessageInfo[], id: string): MessageInfo | undefined {
  for (let index = messages.length - 1; index >= 0; index--) if (messages[index]!.id === id) return messages[index];
  return undefined;
}

/**
 * The part of a kind the reducer streams into (the last text part, the last open reasoning part),
 * its index in the content and its place among the message's parts of that kind.
 */
function streamTarget(message: MessageInfo | undefined, kind: StreamKind): { at: number; ordinal: number; text: string } | null {
  if (message?.type !== "assistant") return null;
  let ordinal = -1;
  let target: { at: number; ordinal: number; text: string } | null = null;
  const content = message.content;
  for (let at = 0; at < content.length; at++) {
    const part = content[at]!;
    if (part.type !== kind) continue;
    ordinal++;
    if (part.type === "text" || !part.time?.completed) target = { at, ordinal, text: part.text };
  }
  return target;
}

/** How many parts of a kind an assistant message holds. */
function partCount(message: MessageInfo | undefined, kind: StreamKind): number {
  if (message?.type !== "assistant") return 0;
  let count = 0;
  for (const part of message.content) if (part.type === kind) count++;
  return count;
}

/** The index in an assistant message's content of the `ordinal`-th part of a kind (-1: the reducer's target), or -1. */
function pageIndex(message: AssistantMessage, kind: StreamKind, ordinal: number): number {
  if (ordinal < 0) return streamTarget(message, kind)?.at ?? -1;
  let seen = -1;
  return message.content.findIndex((part) => part.type === kind && ++seen === ordinal);
}

/**
 * Brings a page's in-flight text and reasoning parts up to what this client received of them
 * (hoorse-mygo inflight_text.go `restore`), and returns
 * the parts the page holds (`covered`): their buffered start and deltas are not applied again, as
 * the held text has them all (their ended event still is). A part of an unfinished message takes
 * `heldTextOnPage`: a part seen from its start by prefix and length, a tail by containment. The
 * daemon can build a page before it emits some of the events buffered during the read, so a page
 * is not always ahead of them.
 */
function restoreHeld(
  page: readonly MessageInfo[],
  held: ReadonlyMap<string, HeldPart>,
): { page: readonly MessageInfo[]; covered: ReadonlySet<string> } {
  const covered = new Set<string>();
  if (!held.size) return { page, covered };
  const restored = page.map((message): MessageInfo => {
    if (message.type !== "assistant") return message;
    let content = message.content;
    for (const kind of ["text", "reasoning"] as const) {
      const part = held.get(heldKey(message.id, kind));
      if (!part) continue;
      const at = pageIndex(message, kind, part.ordinal);
      if (at < 0) continue;
      covered.add(partKey(message.id, kind, part.ordinal));
      const shown = content[at] as Extract<AssistantContent, { type: StreamKind }>;
      if (message.time.completed !== undefined || (shown.type === "reasoning" && shown.time?.completed)) continue;
      const text = heldTextOnPage(shown.text, part);
      if (text === shown.text) continue;
      if (content === message.content) content = [...content];
      (content as AssistantContent[])[at] = { ...shown, text };
    }
    return content === message.content ? message : { ...message, content };
  });
  return { page: restored, covered };
}

/**
 * Whether a page already includes an event buffered during its read. A text or reasoning start or
 * delta: when the page holds its part (`restoreHeld` brought it up to the held text). A tool input
 * delta for a loaded message, as before (its ended event restores the input); a compaction delta
 * names no message, so it applies.
 */
function pageIncludes(entry: BufferedEvent, loaded: ReadonlySet<string>, covered: ReadonlySet<string>): boolean {
  const { event, part } = entry;
  if (event.type === "session.tool.input.delta" || event.type === "session.compaction.delta")
    return loaded.has(String((event.data as { assistantMessageID?: unknown } | undefined)?.assistantMessageID ?? ""));
  if (!part || part.phase === "ended") return false;
  return covered.has(partKey(part.messageID, part.kind, part.ordinal));
}

/** An event that arrived while a page was read, with the text or reasoning part it concerns. */
interface BufferedEvent {
  event: OpenCodeEvent;
  part: StreamPart | null;
}

/** The held part of a stream event and the message it applies to (found once per event). */
interface HeldEvent {
  part: StreamPart | null;
  message?: MessageInfo;
}

export class SessionTimeline {
  private readonly stateSignal = signal<TimelineState>(EMPTY_TIMELINE);
  private readonly retrySignal = signal<AssistantMessage["retry"] | undefined>(undefined);
  private readonly phaseSignal = signal<TimelinePhase>("loading");
  private readonly errorSignal = signal<string | null>(null);
  private readonly notFoundSignal = signal(false);
  private readonly hasOlderSignal = signal(false);
  private readonly loadingOlderSignal = signal(false);
  /** The older-page read's failure. */
  private readonly olderErrorSignal = signal<string | null>(null);
  /** A latest-page read is in flight (`load`). */
  private readonly syncingSignal = signal(false);
  /** Why the current or last read started (the sync toast follows it). */
  private readonly causeSignal = signal<SyncCause>("open");
  /** The event stream dropped (a `disconnected` frame) and hasn't come back with a reset or resume. */
  private readonly streamDownSignal = signal(false);
  /** Latched once the chat has shown its history. */
  private readonly displayedSignal = signal(false);
  /**
   * A read the connection ended, and the cause to read again with: the host's return reads the chat
   * again. Null otherwise.
   */
  private readAgain: SyncCause | null = null;
  private olderCursor: string | undefined;
  /** No screen shows the chat (the host keeps it resident or lingering): its range stays near its newest page (`trim`). */
  private away = false;
  /** The length the range trims again at while away. */
  private trimAt = Infinity;
  /** Older history was let go with no native cursor for it: the next older read finds its place first (`loadOlder`). */
  private trimmed = false;
  /** Counts the trims: an older page read before one would leave a gap (`loadOlder`). */
  private trims = 0;
  /** The message the screen was read from when it was left scrolled up (`keepReadingFrom`), else null. */
  private readingFrom: string | null = null;
  private loadSeq = 0;
  /** The in-flight latest-page read's abort controller (`load`): a superseding read aborts it, as does dispose. */
  private loadController: AbortController | null = null;
  /** Events that arrive while a page read is in flight, replayed on top of it. */
  private buffered: BufferedEvent[] | null = null;
  /**
   * In-flight text and reasoning parts' text as received, by message and kind (`HeldPart`). A reset
   * can skip deltas, so it clears them; a resume replays what was missed, so they continue.
   */
  private readonly held = new Map<string, HeldPart>();
  /**
   * By message and kind, the place of the next part the stream will start, where a page that landed
   * holds more parts of that kind than this client streamed: a start without an ordinal is matched to
   * the page's part by it (`hold`). Gone once the stream catches up, and cleared with `held`.
   */
  private readonly streamAt = new Map<string, number>();
  private chat: ReturnType<typeof createNativeHistoryStream> | null = null;
  /** What `chat` was made for: the fork time and the Side chat's creation time. */
  private chatKey: { forkedAt: number | undefined; sideChatCreatedAt: number | undefined } | null = null;
  /**
   * A shutdown interrupted the turn that is open: nothing runs until the next execution starts, even if the
   * host's active set has not caught up. Set and cleared by `apply`.
   */
  private readonly stalled = signal(false);
  /** The last history `closeTurn` closed, and what it made of it (stream() runs often). */
  private closed: { messages: readonly MessageInfo[]; out: readonly MessageInfo[] } | null = null;
  /** The last `sentMessages` input and output (stream() runs often). */
  private visible: { messages: readonly MessageInfo[]; pending: readonly InboxItem[]; out: readonly MessageInfo[] } | null = null;
  /** The history epoch: bumped when a message id leaves `messageIDs`. */
  private readonly epochSignal = signal(0);
  private readonly messageIDsSignal = signal<readonly string[]>([]);
  private readonly inboxSignal = signal<readonly InboxItem[]>([]);
  private readonly unsentSignal = signal<ReadonlySet<string>>(NO_IDS);
  private epochIDs: readonly string[] = [];
  private stops: (() => void)[] = [];
  private resyncTimer: ReturnType<typeof setTimeout> | undefined;
  /** The timed re-read after an OpenCode-unavailable failure, doubling to 30 s. */
  private unavailableRetryTimer: ReturnType<typeof setTimeout> | undefined;
  private unavailableAttempts = 0;
  /** Commits seen minus commits whose re-read landing cleared the stage (a counter, so a superseded load cannot strand the stage: its successor captures the same unmet seq). */
  private commitSeq = 0;
  private clearedSeq = 0;
  private commandTimer: ReturnType<typeof setTimeout> | undefined;
  /** The blocking command the wait was started for (`itemId` and `started`). */
  private commandKey: string | null = null;
  /** Set when a started wait ends: the key it was for. */
  private readonly commandReady = signal<string | null>(null);
  private commandValue: BlockingCommand | null = null;
  private disposed = false;
  /** The page this device kept was asked for (`seedKept`). */
  private seeded = false;
  /** The read of that page, which the chat's first read waits for (`load`). */
  private seedRead: Promise<void> | undefined;
  /** The range on screen is the kept page, until a read lands (`load` then checks it unchanged, `probeUnchanged`). */
  private kept = false;
  /** The session info the displayed page was read with, before any later catalog refresh. */
  private heldSnapshot: { info: SessionInfo; checkpoint: number } | null = null;

  constructor(
    private readonly host: HostStore,
    readonly sessionID: string,
    private readonly onRelease: () => void = () => {},
  ) {}

  /** Gives back one `openSession`; the host may keep the last released timeline. */
  release() {
    this.onRelease();
  }

  /**
   * The host keeps the chat with no screen showing it (`true`), or a screen shows it again. Away, the range
   * shrinks (`trim`) and trims again each time a page more arrives, so a chat left open stops growing.
   */
  setAway(away: boolean) {
    this.away = away;
    this.trimAt = Infinity;
    // After the leaving screen's own cleanup, which names its reading place (`keepReadingFrom`).
    if (away) queueMicrotask(() => this.away && !this.disposed && untracked(() => this.trim(this.stateSignal())));
  }

  /** Where the screen is read from, a message id, or null at the newest messages: a chat left there keeps it (`trim`). */
  keepReadingFrom(messageID: string | null) {
    this.readingFrom = messageID;
  }

  /**
   * Keeps the newest `MESSAGE_PAGE_SIZE` messages within `AWAY_CHARS` of JSON, and always the newest message, a
   * running execution from its prompt (a range without it would not read as running) and a reading place with a page
   * above it (it returns there at once, not at the start of the range). A narrower window changes no history: the
   * epoch holds.
   */
  private trim(state: TimelineState) {
    const messages = state.messages;
    let from = newestFrom(messages);
    if ((this.host.sessionStatus(this.sessionID)?.type ?? "idle") !== "idle") {
      const info = this.host.session(this.sessionID);
      const { turnId } = executionTurns(messages, info?.fork ? info.time.created : undefined, this.sessionID);
      if (turnId) from = Math.min(from, messages.findIndex((message) => message.id === turnId));
    }
    const reading = this.readingFrom ? messages.findIndex((message) => message.id === this.readingFrom) : -1;
    if (reading >= 0) from = Math.min(from, Math.max(0, reading - MESSAGE_PAGE_SIZE));
    this.trimAt = messages.length - from + MESSAGE_PAGE_SIZE;
    if (from <= 0) return;
    const next = { ...state, messages: messages.slice(from) };
    this.olderCursor = undefined;
    this.trimmed = true;
    this.trims++;
    this.hasOlderSignal.set(true);
    const ids = visibleIDs(next);
    batch(() => {
      this.epochIDs = ids;
      this.messageIDsSignal.set(ids);
      this.setState(next);
    });
  }

  /** Starts loading and listening (the host store calls this on open). */
  start() {
    this.stops.push(this.host.events.leaseSession(this.sessionID));
    this.stops.push(this.host.events.subscribe((frame) => this.onFrame(frame)));
    // A read that failed while no stream was down (the host wasn't reached yet) goes again once it is;
    // a lost stream reads again on its own reset or resume (`onFrame`).
    this.stops.push(
      this.host.link.onStatus((status) => {
        if (status === "online" && this.readAgain !== null && !this.streamDownSignal() && !this.disposed) void this.load(this.readAgain);
      }),
    );
    this.seedKept();
    void this.load("open");
  }

  /**
   * Shows the page this device kept for the chat while its first read is in flight,
   * only when the host's catalog has the chat at the `time.updated` it was
   * kept with, the chat isn't running and the page ends at a finished reply. A page the host read
   * ahead into memory (`ChatHolds.warmStored`) shows at once, so a screen opening the chat
   * draws it in its first frame; otherwise the stored page is read. The host store calls it again once
   * its catalog arrives.
   */
  seedKept(): void {
    if (this.seeded || this.disposed || !this.host.saved.tails) return;
    const info = untracked(() => this.host.session(this.sessionID));
    if (!info || untracked(() => this.phaseSignal()) !== "loading" || untracked(() => this.stateSignal()).messages.length) return;
    this.seeded = true;
    const updated = info.time.updated;
    const show = (kept: CachedSession | null) => {
      if (!kept || this.disposed) return;
      untracked(() => {
        if (this.phaseSignal() !== "loading" || this.stateSignal().messages.length) return;
        if (this.host.session(this.sessionID)?.time.updated !== updated) return;
        const status = this.host.sessionStatus(this.sessionID)?.type;
        if (!kept.messages.length || status === "busy" || status === "retry" || !isSettledPage(kept.messages)) return;
        this.heldSnapshot = { info: kept.info, checkpoint: Date.now() };
        this.kept = true;
        let next: TimelineState = { ...this.stateSignal(), messages: kept.messages, pending: [] };
        for (const item of kept.inbox) next = admitInboxItem(next, item);
        // Its rows came from the kept page, not through a routed delta (Default seed reset).
        unverifyHeld(this.held);
        batch(() => {
          this.setState(next);
          this.hasOlderSignal.set(kept.hasOlder);
        });
      });
    };
    const warm = this.host.chats.takeWarmed(this.sessionID, updated);
    if (warm) show(warm);
    else this.seedRead = this.host.saved.keptTail(this.sessionID, updated).then(show);
  }

  /**
   * The newest page to keep on the device (what a chat no screen shows keeps, `trim`), or null before the
   * host's read lands (a kept page is not written back as if read) and for a chat the catalog doesn't list.
   */
  cachedPage(): CachedSession | null {
    // A disposed timeline keeps no page to save (its page was saved before it was disposed).
    if (this.disposed) return null;
    return untracked(() => {
      const info = this.host.session(this.sessionID);
      if (!info || this.phaseSignal() !== "ready") return null;
      const state = this.stateSignal();
      const messages = sentMessages(state.messages, state.pending);
      const from = newestFrom(messages);
      return { info, messages: messages.slice(from), inbox: [...state.pending], hasOlder: this.hasOlderSignal() || from > 0 };
    });
  }

  /**
   * The chat's sync toast (tracked):
   * `loading` ("Loading conversation") while a chat that hasn't shown its history yet is read on a
   * reachable host, `reconnecting` through a lost connection and the catch-up after it,
   * `catching_up` ("Updating messages", after `UPDATING_TOAST_DELAY_MS`) while reopening reads
   * again; `quiet` ones only past their ceiling. `active`: the chat is on screen.
   *
   * The cause (`syncCause`) is the read's, or the lost stream's: "resume" when the stream went down
   * while the app was hidden, else "reconnect". Core reads one chat at
   * a time, so a finished read is the chat confirmed.
   */
  syncState(active = true): TimelineSyncState {
    const connected = this.host.connected();
    const phase = this.phaseSignal();
    const created = this.host.createdSession(this.sessionID);
    return resolveTimelineSyncState({
      active,
      archived: !!this.info()?.time.archived,
      hasDisplayedHistory: active && (this.displayedSignal() || this.stateSignal().messages.length > 0 || created),
      connected,
      phase: !connected || this.streamDownSignal() ? "disconnected" : this.syncingSignal() ? "syncing" : phase === "error" ? "error" : "ready",
      historyReady: phase === "ready",
      upstreamDown: this.host.eventStatus()?.status === "upstream_down",
      cause: this.causeSignal(),
      created,
      verified: false,
    });
  }

  /** Stops listening (the host store calls this when the last holder releases it). */
  dispose() {
    this.disposed = true;
    this.host.noteOpenCodeUnavailable(this.sessionID, null);
    clearTimeout(this.unavailableRetryTimer);
    this.unavailableRetryTimer = undefined;
    if (this.commitSeq > this.clearedSeq) this.host.queueRefresh(this.sessionID);
    clearTimeout(this.resyncTimer);
    clearTimeout(this.commandTimer);
    for (const stop of this.stops.splice(0)) stop();
    // Drop the retained page and projection. The host saves any kept page before this.
    this.loadController?.abort();
    this.loadController = null;
    this.olderCursor = undefined;
    this.stateSignal.set(EMPTY_TIMELINE);
    this.lastEndSignal.set(undefined);
    this.retrySignal.set(undefined);
    this.messageIDsSignal.set([]);
    this.inboxSignal.set(EMPTY_TIMELINE.pending);
    this.unsentSignal.set(NO_IDS);
    this.heldSnapshot = null;
    this.held.clear();
    this.streamAt.clear();
    this.buffered = null;
    this.readAgain = null;
    this.epochIDs = [];
    this.chat = null;
    this.chatKey = null;
    this.visible = null;
  }

  /**
   * The composer's "Move to background" offer, tracked: the shells and Code Mode scripts the running
   * assistant message waits on, once the first has run for 3 seconds by the host's execution clock, or
   * after at most 3 seconds here when the host's clock is ahead (a script waits out a pending
   * permission). Null otherwise. The app reads it only while the session runs and is writable;
   * `host.moveToBackground` acts on it.
   */
  readonly backgroundCommand: Accessor<BlockingCommand | null> = () => {
    const command = blockingCommand(this.messages(), { permissionPending: this.permissions().length > 0 });
    const ready = this.commandReady();
    if (!command) {
      if (this.commandKey !== null) {
        clearTimeout(this.commandTimer);
        this.commandKey = null;
      }
      this.commandValue = null;
      return null;
    }
    const key = `${command.itemId}\n${command.started}`;
    if (key !== this.commandKey) {
      clearTimeout(this.commandTimer);
      this.commandKey = key;
      const wait = backgroundCommandWait(command);
      // Publish after this bounded client wait even when the host's clock is ahead.
      if (wait > 0 && !this.disposed) this.commandTimer = setTimeout(() => this.commandReady.set(key), wait);
    }
    if (ready !== key && backgroundCommandWait(command) > 0) {
      this.commandValue = null;
      return null;
    }
    const previous = this.commandValue;
    if (previous && previous.itemId === command.itemId && previous.started === command.started && previous.count === command.count)
      return previous;
    this.commandValue = command;
    return command;
  };

  /** A read for the screen is in flight: the latest page or an older one (untracked; the phone preload waits). */
  reading(): boolean {
    return untracked(() => this.syncingSignal() || this.loadingOlderSignal());
  }

  /** Why the current or last read started, or why the stream went down (tracked). */
  readonly syncCause: Accessor<SyncCause> = () => this.causeSignal();

  /**
   * The read's phase. A read the connection ended is no failure (`followConnection`):
   * a first read stays "loading" and a later one keeps what the chat shows, until the host is back
   * and the chat is read again.
   */
  readonly state: Accessor<TimelinePhase> = () => this.phaseSignal();
  readonly error: Accessor<string | null> = () => this.errorSignal();
  /**
   * The host answered that this session does not exist. A load that fails as not found sets it,
   * including the re-read after the session's `session.deleted`; a load that succeeds clears it.
    * `error()` still reads "This session no longer exists." then.
    */
  readonly notFound: Accessor<boolean> = () => this.notFoundSignal();
  /** A revert is staged and waits for a rewind. */
  readonly stagedRevert: Accessor<boolean> = () => Boolean(this.info()?.revert);

  /** A committed revert whose re-read has not landed yet (the stage must not clear early). */
  revertLandingPending(): boolean {
    return this.commitSeq > this.clearedSeq;
  }
  /** The session record (from the host catalog, live). */
  readonly info: Accessor<SessionInfo | undefined> = () => this.host.session(this.sessionID);
  /** V2 messages, oldest → newest, deltas applied; queued prompts are materialized at the end. */
  readonly messages: Accessor<readonly MessageInfo[]> = () => this.stateSignal().messages;
  /** Queued prompts not delivered yet. */
  readonly inbox: Accessor<readonly InboxItem[]> = () => this.inboxSignal();
  /** Steers no turn is going to pick up (`unsentSteerIDs`): the composer's queue shows them too. */
  readonly unsent: Accessor<ReadonlySet<string>> = () => this.unsentSignal();
  readonly hasOlder: Accessor<boolean> = () => this.hasOlderSignal();
  readonly loadingOlder: Accessor<boolean> = () => this.loadingOlderSignal();
  /**
   * Why the last older-page read failed, or null (tracked; `TimelineSyncErrorCallout` shows it as
   * "Couldn't refresh session history." with a Retry that
   * calls `loadOlder`). The next older read clears it as it starts; it is no read failure of the
   * session (`error()`).
   */
  readonly olderError: Accessor<string | null> = () => this.olderErrorSignal();
  readonly permissions: Accessor<readonly PermissionRequest[]> = () => this.host.sessionPermissions(this.sessionID);
  readonly forms: Accessor<readonly FormInfo[]> = () => this.host.sessionForms(this.sessionID);
  readonly status: Accessor<SessionStatus | undefined> = () => this.host.sessionStatus(this.sessionID);

  /**
   * The stream snapshot the chat renders: settled `items` and the live `head`. Prompts queued for
   * delivery stay out: the composer's queue shows them.
   */
  readonly stream: Accessor<ChatStreamSnapshot> = () => {
    const state = this.stateSignal();
    // An observer scheduled by disposal may still ask for the stream.
    if (this.disposed) return EMPTY_CHAT_STREAM;
    let visible = this.visible;
    if (!visible || visible.messages !== state.messages || visible.pending !== state.pending) {
      visible = { messages: state.messages, pending: state.pending, out: sentMessages(state.messages, state.pending) };
      this.visible = visible;
    }
    const messages = this.closeTurn(state, visible.out);
    const info = this.host.session(this.sessionID);
    const forkedAt = info?.fork ? info.time.created : undefined;
    const sideChatCreatedAt = this.host.sideChatCreatedAt(this.sessionID);
    const key = this.chatKey;
    if (!this.chat || !key || key.forkedAt !== forkedAt || key.sideChatCreatedAt !== sideChatCreatedAt) {
      this.chat = createNativeHistoryStream(this.sessionID, forkedAt, sideChatCreatedAt);
      this.chatKey = { forkedAt, sideChatCreatedAt };
    }
    return this.chat.update(messages);
  };

  /**
   * The messages the stream projects. A turn with no closing record reads as running, so one is added here
   * when nothing is running it, and the turn and its tool calls read as ended:
   * - a notice still in the inbox has started no turn (a stopped parent keeps it there);
   * - a crash or a shutdown of OpenCode writes no record, so a turn the host is not running is over.
   *   A prompt still on its way keeps the chat working: the host says the run started a moment after it
   *   takes the prompt.
   */
  private closeTurn(state: TimelineState, messages: readonly MessageInfo[]): readonly MessageInfo[] {
    const last = messages.at(-1);
    if (!last) return messages;
    const waits = (message: MessageInfo) => state.pending.some((item) => item.id === message.id);
    let at = messages.length - 1;
    while (at >= 0 && messages[at]!.type === "synthetic" && waits(messages[at]!)) at--;
    const noTurn = at < messages.length - 1 && (at < 0 || messages[at]!.type === "idle");
    if (!noTurn) {
      if (last.type === "idle") return messages;
      if (!this.stalled() && (!this.host.notRunning(this.sessionID) || waits(last))) return messages;
    }
    if (this.closed?.messages !== messages) {
      const created = (last.type === "assistant" && last.time.completed) || last.time.created;
      this.closed = { messages, out: [...messages, { id: `${last.id}:ended`, type: "idle", outcome: "interrupted", time: { created } }] };
    }
    return this.closed.out;
  }

  /**
   * Loaded message ids, oldest first, without the prompts queued for delivery (the app store's
   * `messageIDs`: `session.pending.status(…) !== "queued"`). A steering prompt is listed.
   */
  readonly messageIDs: Accessor<readonly string[]> = () => this.messageIDsSignal();

  /**
   * The history epoch (tracked): `<sessionID>:<n>`, where n
   * grows each time a message leaves `messageIDs` (a revert, a compaction rewrite, a reload that
   * drops pages). Older pages and new or delivered prompts keep it. Find and the prompt index start
   * over when it changes.
   */
  readonly historyEpoch: Accessor<string> = () => `${this.sessionID}:${this.epochSignal()}`;

  /** How the newest run ended, null while one runs, undefined with no message loaded: a streamed delta leaves it as it is. */
  readonly lastEnd: Accessor<IdleMessage | null | undefined> = () => this.lastEndSignal();
  private readonly lastEndSignal = signal<IdleMessage | null | undefined>(undefined);

  /** Sets the timeline state and bumps the history epoch when a listed message left. */
  private setState(next: TimelineState, sameMessageIDs = false) {
    const current = this.stateSignal();
    let ids = this.epochIDs;
    if (!sameMessageIDs && (next.messages !== current.messages || next.pending !== current.pending)) {
      if (next.pending.length === 0 && current.pending.length === 0 && next.messages.length === ids.length) {
        let same = true;
        for (let i = 0; i < ids.length; i++) if (next.messages[i]!.id !== ids[i]) { same = false; break; }
        if (!same) ids = visibleIDs(next);
      } else ids = visibleIDs(next);
    }
    let removed = false;
    const idsChanged = ids !== this.epochIDs;
    if (idsChanged) {
      if (this.epochIDs.length) {
        const kept = new Set(ids);
        removed = this.epochIDs.some((id) => !kept.has(id));
      }
      this.epochIDs = ids;
    }
    const pending = next.pending !== this.inboxSignal();
    // Kept as a set of its own, so a streamed delta does not wake the queue.
    const unsent = unsentSteerIDs(next.messages, next.pending);
    const held = untracked(() => this.unsentSignal());
    const unsentChanged = unsent.size !== held.size || [...unsent].some((id) => !held.has(id));
    batch(() => {
      if (pending) this.inboxSignal.set(next.pending);
      if (unsentChanged) this.unsentSignal.set(unsent);
      if (idsChanged) this.messageIDsSignal.set(ids);
      this.stateSignal.set(next);
      const end = next.messages.findLast((m) => m.type === "idle" || m.type === "user" || m.type === "assistant");
      this.lastEndSignal.set(next.messages.length === 0 ? undefined : end?.type === "idle" ? end : null);
      this.retrySignal.set(next.messages.findLast((message): message is AssistantMessage => message.type === "assistant")?.retry);
      if (removed) this.epochSignal.set(untracked(() => this.epochSignal()) + 1);
    });
    if (untracked(() => this.phaseSignal()) === "ready") this.host.saved.noteTailChange(this);
    if (next.messages.length > this.trimAt) untracked(() => this.trim(next));
  }

  /**
   * The `before` that forks through the reply `through`, its closing idle record included;
   * undefined forks the whole session. Throws "That reply
   * is no longer available. Refresh the session before forking." when it is not loaded.
   */
  forkBefore(through: string): string | undefined {
    const messages = this.stateSignal().messages;
    return forkBefore(this.messageIDs(), through, (id) => messages.find((message) => message.id === id)?.type);
  }

  /** The message "Rewind latest turn" targets, if any. */
  readonly latestRewindTarget: Accessor<string | undefined> = () => {
    const snapshot = this.stream();
    return latestRewindTarget(snapshot.items, snapshot.head);
  };

  /** Display rows (`projectChatRows`) of the loaded messages. */
  readonly rows: Accessor<ChatRow[]> = () => {
    this.stream();
    return this.chat?.rows() ?? [];
  };

  /**
   * The retry of the running step, if any (drives the "Waiting" status). Its own signal, set with the
   * state: every session-wide status reads it, and a streamed delta changes the messages, not the retry.
   */
  readonly retry: Accessor<AssistantMessage["retry"] | undefined> = () => this.retrySignal();

  /**
   * The reset probe: on a stream reset or resume, and when a chat opens on the page this device kept, an
   * unchanged chat is confirmed with one small read instead of a full latest-page re-read.
   * The session has nothing the held range lacks when its history fields are unchanged,
   * it is not running, and its newest message is the one the held range ends with
   * (deltas and shell messages do not touch `time.updated`, so those two guard it). Returns
   * the held range as its own page when verified, else null (the ordinary read follows).
   */
  private async probeUnchanged(signal: AbortSignal): Promise<Page<MessageInfo> | null> {
    const current = this.stateSignal();
    const held = this.heldSnapshot;
    // Mid-stream held deltas (not whole seeded parts) mean text the held range may lack.
    if (!held || held.info.time.updated >= held.checkpoint || (this.phaseSignal() !== "ready" && !this.kept) ||
        [...this.held.values()].some((entry) => !entry.whole)) return null;
    const messages = sentMessages(current.messages, current.pending);
    // A reset clears the delta tracker. An unfinished reply may still differ from the
    // server's, even if its message ID and timestamps are the same.
    if (!isSettledPage(messages)) return null;
    const api = this.host.api;
    const id = this.sessionID;
    try {
      const [info, active, newest] = await Promise.all([
        this.host.readWhileCreated(id, () => api.getSession(id, signal), signal),
        api.activeSessions(signal),
        api.listMessages(id, { limit: 1, order: "desc" }, signal),
      ]);
      if (!info || id in active) return null;
      // The list and detail routes return the same session shape, but can be read on either
      // side of a view receipt, which updates time.viewed without touching history.
      // Changes to title, model, agent and permissions advance time.updated. Outcome
      // summarizes the newest terminal message; it is not a separate history version.
      const { info: heldInfo } = held;
      if (info.id !== heldInfo.id || info.time.created !== heldInfo.time.created ||
          info.time.updated !== heldInfo.time.updated || info.time.archived !== heldInfo.time.archived ||
          !sameValue(info.location, heldInfo.location) || !sameValue(info.revert, heldInfo.revert)) return null;
      if (info.time.busy !== undefined && (info.time.idle === undefined || info.time.busy > info.time.idle)) return null;
      const heldNewest = messages.at(-1);
      const probeNewest = newest.data[0];
      if (!heldNewest || heldNewest.id !== probeNewest?.id || !sameValue(heldNewest.time, probeNewest.time)) return null;
      return { data: [...messages].reverse(), cursor: { next: this.olderCursor } };
    } catch {
      // The ordinary read that follows reports a real failure.
      return null;
    }
  }

  /**
   * Re-reads the latest page (keeps older loaded pages). `cause` is why, for the sync toast
   * (default `repair`: a retry or a read the store starts on its own).
   */
  async load(cause: SyncCause = "repair"): Promise<void> {
    if (this.disposed) return;
    const seq = ++this.loadSeq;
    // A superseding read cancels the one it replaces (Hoorse's restartReads): the transport
    // need not finish it, and its result can never land.
    this.loadController?.abort();
    const controller = new AbortController();
    this.loadController = controller;
    const api = this.host.api;
    const id = this.sessionID;
    // Captured, not consumed: a commit arriving during this read bumps commitSeq again and
    // schedules the next load, so this landing only clears the stage up to this seq.
    const capturedSeq = this.commitSeq;
    this.buffered = [];
    this.readAgain = null;
    this.host.chats.noteScreenRead();
    batch(() => {
      this.causeSignal.set(cause);
      this.syncingSignal.set(true);
      if (this.phaseSignal() === "error") this.phaseSignal.set("loading");
    });
    try {
      // Inbox, permissions and forms are read while the range is checked.
      const inputsAsked = this.host.inputsAsked();
      const inputs = Promise.all([
        this.host.readWhileCreated(id, () => api.listInbox(id, controller.signal), controller.signal).catch(() => [] as InboxItem[]),
        this.host.readWhileCreated(id, () => api.listPermissions(id, controller.signal), controller.signal).catch(() => null),
        this.host.readWhileCreated(id, () => api.listForms(id, controller.signal), controller.signal).catch(() => null),
      ]);
      if (cause === "open" && this.seedRead) await this.seedRead;
      // A reset or resume, or an open on the page this device kept, first probes whether the held range
      // still stands (probeUnchanged): verified unchanged, the full page read is skipped.
      const probed = cause === "reconnect" || cause === "resume" || this.kept ? await this.probeUnchanged(controller.signal) : null;
      if (seq !== this.loadSeq || this.disposed || controller.signal.aborted) return;
      const info = untracked(this.info);
      const checkpoint = Date.now();
      let [page, [inbox, permissions, forms]] = await Promise.all([
        probed ?? this.host.readWhileCreated(id, () => this.host.readMessagePage({ sessionID: id, limit: MESSAGE_PAGE_SIZE, order: "desc" }, controller.signal), controller.signal),
        inputs,
      ]);
      if (seq !== this.loadSeq || this.disposed) return;
      if (!probed) page = await this.readBack(page, controller.signal);
      if (seq !== this.loadSeq || this.disposed) return;
      this.kept = false;
      if (!probed) this.heldSnapshot = info ? { info, checkpoint } : null;
      keepMediaBytes(this.stateSignal().messages, page.data);
      // A reconnect follows a lost stream, which can skip deltas: the text the chat held goes then.
      const { page: latest, covered } = restoreHeld(
        restoreOpenReasoning([...page.data].reverse(), cause === "reconnect" ? [] : this.stateSignal().messages),
        this.held,
      );
      const buffered = this.buffered ?? [];
      this.buffered = null;
      batch(() => {
        const current = this.stateSignal();
        this.noteStreamPlaces(current.messages, latest);
        let next: TimelineState = { ...current, messages: replaceLatest(current.messages, latest), pending: [] };
        for (const item of inbox) next = admitInboxItem(next, item);
        // An event the page already includes would be applied twice (`pageIncludes`).
        const loaded = new Set(latest.map((message) => message.id));
        for (const entry of buffered) if (!pageIncludes(entry, loaded, covered)) next = applySessionEvent(next, entry.event, id);
        // Deltas applied between restoring the page and writing it (and the replay above)
        // must not leave a part verified. This also covers the
        // committed-revert re-read below: it lands through this same load.
        unverifyHeld(this.held);
        if (capturedSeq > this.clearedSeq) {
          this.clearedSeq = capturedSeq;
          if (next.info?.revert) next = { ...next, info: { ...next.info, revert: undefined } };
          this.host.clearStagedRevert(id);
          // One record re-read after the landing, so the catalog also picks up anything else
          // the commit changed (time.updated included); nothing is pending any more.
          this.host.queueRefresh(id);
        }
        this.setState(next);
        // The read let go of the oldest held message (more new ones than it holds, or a rewind past it): the held
        // cursor goes on from a place no longer loaded, or no longer in the chat.
        const oldest = current.messages[0];
        const lost = !!oldest && !next.messages.some((message) => message.id === oldest.id);
        // A trimmed range keeps its rebuild (`loadOlder`): this page's cursor would re-read what it holds.
        if (!probed && ((this.olderCursor === undefined && !this.trimmed) || current.messages.length === 0 || lost)) {
          // An older read still in flight continues the range that was just let go.
          if (lost) this.trims++;
          this.olderCursor = page.cursor.next ?? undefined;
          this.trimmed = false;
          // A page under the session's learned budget can hold fewer than 20 and still have more.
          const limit = Math.min(MESSAGE_PAGE_SIZE, this.host.messagePageLimit(id) ?? MESSAGE_PAGE_SIZE);
          this.hasOlderSignal.set(!!page.cursor.next && page.data.length >= limit);
        } else if (probed && this.olderCursor === undefined && this.hasOlderSignal()) {
          // A kept page has no native cursor: the first older read finds its place (`loadOlder`).
          this.trimmed = true;
        }
        this.host.setSessionInputs(id, permissions, forms, inputsAsked);
        this.errorSignal.set(null);
        this.notFoundSignal.set(false);
        this.unavailableAttempts = 0;
        clearTimeout(this.unavailableRetryTimer);
        this.unavailableRetryTimer = undefined;
        this.host.noteOpenCodeUnavailable(id, null);
        this.phaseSignal.set("ready");
        this.syncingSignal.set(false);
        this.displayedSignal.set(true);
      });
      if (this.loadController === controller) this.loadController = null;
      this.host.saved.noteTailChange(this);
    } catch (error) {
      if (seq !== this.loadSeq || this.disposed) return;
      // An aborted read was superseded (or this timeline disposed): never a failure - no error
      // state, no readAgain, no retry.
      if (controller.signal.aborted) return;
      if (this.loadController === controller) this.loadController = null;
      this.buffered = null;
      // A read the connection ended waits for the host (`readAgain`); the chat stays as it is.
      if (isConnectionEnded(error) || !this.host.connected()) {
        this.readAgain = this.causeSignal();
        return;
      }
      // A transient OpenCode-unavailable retries on its own: the host is named unavailable
      // in the sidebar meanwhile, and the read runs again on a growing quiet delay until
      // OpenCode answers — no click, navigation or reconnect needed.
      if (isOpenCodeUnavailableOrStarting(error)) {
        batch(() => {
          this.errorSignal.set(errorMessage(error));
          this.notFoundSignal.set(false);
          this.phaseSignal.set("error");
          this.syncingSignal.set(false);
        });
        this.host.noteOpenCodeUnavailable(id, error);
        if (this.disposed) return;
        clearTimeout(this.unavailableRetryTimer);
        const delay = Math.min(1_000 * 2 ** this.unavailableAttempts, 30_000);
        this.unavailableAttempts += 1;
        this.unavailableRetryTimer = setTimeout(() => {
          this.unavailableRetryTimer = undefined;
          if (!this.disposed) void this.load("repair");
        }, delay);
        return;
      }
      this.host.noteOpenCodeUnavailable(id, null);
      batch(() => {
        const gone = isNotFound(error);
        this.errorSignal.set(gone ? "This session no longer exists." : errorMessage(error));
        this.notFoundSignal.set(gone);
        this.phaseSignal.set("error");
        this.syncingSignal.set(false);
      });
      // A chat the host keeps live without a screen fails only itself: it is let go.
      this.host.chats.noteReadFailure(this.sessionID, error);
    }
  }

  /**
   * The newest page, or it and the pages back to the loaded range. A read that shares no message with what is loaded
   * drops the loaded ones (`replaceLatest`); a reader scrolled up in them would be thrown from their place, so what
   * arrived is read back to them, up to `READ_BACK_PAGES`. Past that, or once they are gone, the page stands alone.
   */
  private async readBack(page: Page<MessageInfo>, signal: AbortSignal): Promise<Page<MessageInfo>> {
    const state = untracked(() => this.stateSignal());
    // Without the prompts still waiting: the host's history doesn't hold them, and theirs is the newest time.
    const waiting = new Set(state.pending.map((item) => item.id));
    const held = state.messages.filter((message) => !waiting.has(message.id));
    const newest = held.at(-1);
    if (!this.readingFrom || !newest || !held.some((message) => message.id === this.readingFrom)) return page;
    const ids = new Set(held.map((message) => message.id));
    const reaches = (data: readonly MessageInfo[]) => data.some((message) => ids.has(message.id));
    let { data, cursor } = page;
    // A page older than what is held is a rewind, not new messages: there is nothing to reach.
    for (let pages = 0; pages < READ_BACK_PAGES && cursor.next && !reaches(data) && (data.at(-1)?.time.created ?? 0) >= newest.time.created; pages++) {
      const next = cursor.next;
      const older = await this.host.readWhileCreated(this.sessionID, () => this.host.readMessagePage({ sessionID: this.sessionID, limit: READ_BACK_PAGE_SIZE, cursor: next }, signal), signal);
      data = [...data, ...older.data];
      cursor = older.cursor;
    }
    return reaches(data) ? { data, cursor } : page;
  }

  /** Loads the next older page (20 messages). */
  async loadOlder(): Promise<void> {
    if (this.disposed) return;
    if (this.loadingOlderSignal() || (!this.olderCursor && !this.trimmed)) return;
    const cursor = this.olderCursor;
    const trims = this.trims;
    this.host.chats.noteScreenRead();
    batch(() => {
      this.olderErrorSignal.set(null);
      this.loadingOlderSignal.set(true);
    });
    try {
      const read = (request: { cursor?: string; limit: number }) =>
        this.host.readWhileCreated(this.sessionID, () =>
          this.host.readMessagePage({ sessionID: this.sessionID, limit: request.limit, ...(request.cursor ? { cursor: request.cursor } : { order: "desc" as const }) }),
        );
      let page = cursor ? await read({ cursor, limit: MESSAGE_PAGE_SIZE }) : null;
      let data = page?.data ?? [];
      if (!page) {
        // Trimmed (`trim`): the native paging position is rebuilt at the oldest kept message by reading
        // from the newest through it (timeline-sync.md); no native cursor is made up.
        const kept = untracked(() => this.stateSignal()).messages;
        const at = (read: Page<MessageInfo>) => read.data.findIndex((message) => message.id === kept[0]?.id);
        page = await read({ limit: Math.min(MAX_MESSAGE_PAGE, kept.length + MESSAGE_PAGE_SIZE) });
        while (at(page) < 0 && trims === this.trims) {
          if (!page.cursor.next || this.disposed) throw new Error("Could not load older messages");
          page = await read({ cursor: page.cursor.next, limit: MAX_MESSAGE_PAGE });
        }
        data = page.data.slice(at(page) + 1);
      }
      // A trim meanwhile let go of the range this page continues.
      if (this.disposed || trims !== this.trims) return;
      this.trimmed = false;
      // The cursor keeps the first page's direction (newest → oldest), so reverse it.
      const older = [...data].reverse();
      batch(() => {
        const current = this.stateSignal();
        this.setState({ ...current, messages: prependOlder(current.messages, older) });
        // After the write: the only gap it
        // covers is a delta landing during the read itself, which verifies the part before
        // the write; nothing in nsh is async between the read's await and the write, and
        // prependOlder never overwrites a loaded part.
        this.olderCursor = page.cursor.next ?? undefined;
        this.hasOlderSignal.set(!!page.cursor.next && page.data.length > 0);
        unverifyHeld(this.held);
      });
    } catch (error) {
      if (!this.disposed) this.olderErrorSignal.set(error instanceof Error && error.message ? error.message : "Could not load older messages");
    } finally {
      this.loadingOlderSignal.set(false);
    }
  }

  /**
   * Shows a prompt the client just sent before its event arrives (idempotent by id). A prompt that is
   * a loaded message but no longer pending was already delivered (its events beat the send's reply, as
   * they can over a phone link): queuing it again would leave it queued, where rewind skips it.
   */
  admit(item: InboxItem) {
    if (this.disposed) return;
    const state = this.stateSignal();
    if (!state.pending.some((entry) => entry.id === item.id) && state.messages.some((message) => message.id === item.id)) return;
    this.setState(admitInboxItem(state, item));
  }

  /** Applies one event (exported for tests and fixtures). */
  apply(event: OpenCodeEvent) {
    if (this.disposed || eventSessionID(event) !== this.sessionID) return;
    const current = this.stateSignal();
    const held = this.hold(event, current.messages);
    if (this.buffered) this.buffered.push({ event, part: held.part });
    const routed = held.part ? this.route(event, held.part, held.message) : event;
    const next = routed ? applySessionEvent(current, routed, this.sessionID) : current;
    // Reducer edits keep the message array's ids; only their content/time fields change.
    const sameIDs = next.messages.length === current.messages.length && next.pending === current.pending;
    if (next !== current) this.setState(next, sameIDs);
    if (event.type === "session.execution.started") this.stalled.set(false);
    else if (event.type === "session.execution.interrupted" && (event.data as { reason?: unknown } | undefined)?.reason === "shutdown") this.stalled.set(true);
    const ended =
      event.type === "session.execution.succeeded" || event.type === "session.execution.failed" || event.type === "session.execution.interrupted";
    if (ended) this.host.saved.noteTailChange(this, true);
    if (ended && hasOpenTools(next.messages)) this.scheduleResync();
    // A revert committed elsewhere: never applied here (needs a snapshot) — re-read the
    // head page and inbox; the stage clears only when that re-read lands, in the same update
    // as the messages. 30 ms coalesces a burst of commits into one re-read.
    if (event.type === "session.revert.committed") {
      this.commitSeq++;
      this.scheduleResync(30);
    }
  }

  /**
   * Keeps the text of in-flight parts as received (inflight-text.ts `receive`) and returns the part a
   * text or reasoning event concerns. An event without an ordinal is placed as the reducer places it:
   * a start after the parts the stream started (`streamAt`, else the message's), a delta or end in
   * the held part, else the reducer's target.
   */
  private hold(event: OpenCodeEvent, messages: readonly MessageInfo[]): HeldEvent {
    const data = event.data as { assistantMessageID?: unknown; ordinal?: unknown; delta?: unknown; text?: unknown } | undefined;
    const messageID = String(data?.assistantMessageID ?? "");
    if (event.type === "session.step.ended" || event.type === "session.step.failed") {
      for (const kind of ["text", "reasoning"] as const) {
        this.held.delete(heldKey(messageID, kind));
        this.streamAt.delete(heldKey(messageID, kind));
      }
      return { part: null };
    }
    if (event.type === "session.execution.succeeded" || event.type === "session.execution.failed" || event.type === "session.execution.interrupted") {
      this.held.clear();
      this.streamAt.clear();
      return { part: null };
    }
    const stream = STREAM_EVENT.exec(event.type);
    if (!stream) return { part: null };
    const kind = stream[1] as StreamKind;
    const phase = stream[2] as StreamPart["phase"];
    const key = heldKey(messageID, kind);
    const message = findMessage(messages, messageID);
    let ordinal = typeof data?.ordinal === "number" ? data.ordinal : undefined;
    if (phase === "started") {
      const next = this.streamAt.get(key);
      if (next !== undefined) {
        const count = partCount(message, kind);
        ordinal ??= next;
        if (ordinal + 1 >= count) this.streamAt.delete(key);
        else this.streamAt.set(key, ordinal + 1);
      } else ordinal ??= partCount(message, kind);
      this.held.set(key, { ordinal, text: "", whole: true, verified: 0 });
      return { part: { messageID, kind, phase, ordinal }, message };
    }
    let part = this.held.get(key);
    ordinal ??= part?.ordinal ?? streamTarget(message, kind)?.ordinal ?? -1;
    // A reasoning part's end completes it: nothing of it is in flight.
    if (phase === "ended" && kind === "reasoning") {
      this.held.delete(key);
      return { part: { messageID, kind, phase, ordinal }, message };
    }
    if (!part || part.ordinal !== ordinal) {
      part = { ordinal, text: "", whole: false, verified: 0 };
      this.held.set(key, part);
    }
    if (phase === "delta") part.text += String(data?.delta ?? "");
    else {
      part.text = typeof data?.text === "string" ? data.text : part.text;
      part.whole = true;
      // The end replaces the held text, which need no longer start with what the part showed.
      part.verified = 0;
    }
    return { part: { messageID, kind, phase, ordinal }, message };
  }

  /**
   * What a text or reasoning event may apply to its message as the timeline holds it (Hoorse's
   * inflight-text.ts `route`; hoorse-mygo `pageHolds`). A page can be ahead of the stream: it holds
   * text and parts whose events are still on their way. A start of a part the message already holds
   * is dropped (it would open a second one); an event for a part the reducer doesn't stream into
   * (a later part followed it) is dropped; a delta adds only what its part lacks (`lacking`), so
   * deltas the page already shows only advance the held text until it catches up. Null drops it.
   */
  private route(event: OpenCodeEvent, part: StreamPart, message: MessageInfo | undefined): OpenCodeEvent | null {
    if (message?.type !== "assistant") return event;
    if (part.phase === "started") return partCount(message, part.kind) > part.ordinal ? null : event;
    const target = streamTarget(message, part.kind);
    if (!target) return event;
    if (part.ordinal >= 0 && target.ordinal !== part.ordinal) return null;
    const held = this.held.get(heldKey(part.messageID, part.kind));
    if (part.phase === "ended" || !held) return event;
    const delta = String((event.data as { delta?: unknown } | undefined)?.delta ?? "");
    const missing = lacking(target.text, held, delta);
    if (missing === undefined) return null;
    // Applied, the event leaves the part showing all the text held: the next delta of an unbroken
    // stream compares lengths only. Every branch that returns a delta -
    // including nsh's diverged case, where it applies as it came - verifies it.
    if (held.whole) held.verified = held.text.length;
    return missing === delta ? event : ({ ...event, data: { ...(event.data as object), delta: missing } } as OpenCodeEvent);
  }

  /**
   * Where a page that lands holds more text or reasoning parts in an unfinished message than this
   * client streamed, remembers how many it streamed (`streamAt`): those parts' starts are still on
   * their way.
   */
  private noteStreamPlaces(before: readonly MessageInfo[], page: readonly MessageInfo[]) {
    for (const message of page) {
      if (message.type !== "assistant" || message.time.completed !== undefined) continue;
      const streamed = findMessage(before, message.id);
      if (!streamed) continue;
      for (const kind of ["text", "reasoning"] as const) {
        const key = heldKey(message.id, kind);
        const count = partCount(streamed, kind);
        if (!this.streamAt.has(key) && partCount(message, kind) > count) this.streamAt.set(key, count);
      }
    }
  }

  private scheduleResync(delayMs = 250) {
    clearTimeout(this.resyncTimer);
    this.resyncTimer = setTimeout(() => void this.load("repair"), delayMs);
  }

  private onFrame(frame: EventFrame) {
    if (this.disposed) return;
    if (frame.type === "event") {
      this.apply(frame.event);
      // The app re-reads a session on its `session.deleted`; a 404 is `notFound`.
      if (frame.event.type === "session.deleted" && eventSessionID(frame.event) === this.sessionID) void this.load("repair");
    } else if (frame.type === "disconnected") {
      // The read after a lost stream takes its cause: a stream lost
      // while the app is hidden comes back as a resume, quiet unless slow; otherwise "Reconnecting".
      batch(() => {
        this.causeSignal.set(this.host.appVisible() ? "reconnect" : "resume");
        this.streamDownSignal.set(true);
      });
    } else if (frame.type === "reset") {
      // A stream that came back after a lost connection or a restart, else an overflow the host repairs.
      const wasDown = this.streamDownSignal();
      this.streamDownSignal.set(false);
      // The stream can have skipped deltas: what follows of an in-flight part is a tail.
      // Every reset reads again, echo or not: a demand change's reset can carry a dropped queue
      // and a page read before the subscription started holds neither (the review's LOSS cases).
      this.held.clear();
      this.streamAt.clear();
      void this.load(frame.reason === "overflow" ? "repair" : wasDown ? this.causeSignal() : "reconnect");
    } else if (frame.type === "resumed") {
      // An accepted resume replays what the stream missed: only a session it added, or a read the
      // connection ended, reads again.
      const wasDown = this.streamDownSignal();
      this.streamDownSignal.set(false);
      const again = this.readAgain;
      if (again !== null || frame.added?.sessions.includes(this.sessionID))
        void this.load(wasDown ? this.causeSignal() : (again ?? "repair"));
    }
  }
}

/** Where the page kept on the device starts, by the rule `SessionTimeline.trim` and `cachedPage` share: the newest `MESSAGE_PAGE_SIZE` messages within `AWAY_CHARS` of JSON, and always the newest one. */
function newestFrom(messages: readonly MessageInfo[]): number {
  let from = Math.max(0, messages.length - 1);
  for (let chars = JSON.stringify(messages[from] ?? null).length; from > 0 && messages.length - from < MESSAGE_PAGE_SIZE; from--) {
    chars += JSON.stringify(messages[from - 1]).length;
    if (chars > AWAY_CHARS) break;
  }
  return from;
}
