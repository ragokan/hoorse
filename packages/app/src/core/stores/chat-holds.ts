// The chats a host keeps open: the ones screens hold, and the ones it keeps itself so a switch shows rows at once.
// A chat left while it runs stays live, because its events are the only copy of its reply so far. One left idle stays
// resident for a while. A phone also keeps its running main chats live and reads the pages of its newest ones ahead
// (cache/preload.ts). The rules are in docs/timeline-sync.md, "Changing demand on a live stream".
import { signal, untracked, type Accessor } from "nsh";
import { createRootPreload, preloadEnvironment, WARM_CHARS, WARM_ROOTS, type PreloadEnvironment, type PreloadHost } from "../cache/preload";
import { CACHE_MESSAGES, isSettledPage, type CachedSession } from "../cache/tail-store";
import { coalesced } from "../time";
import type { SessionInfo } from "../types";
import type { HostStore } from "./host-store";
import { SessionTimeline } from "./session-timeline";

/** Chats no screen holds that stay live: left while they run, and on a phone the running main chats. */
export const LINGERING_SESSIONS = 6;

/** Just-left idle chats kept resident, trimmed (`SessionTimeline.setAway`), oldest first. */
export const RESIDENT_SESSIONS = 6;

interface OpenChat {
  timeline: SessionTimeline;
  refs: number;
}

/** What the holds follow of the host besides its public reads (tracked). */
interface HostSignals {
  sessions: Accessor<ReadonlyMap<string, SessionInfo>>;
  /** The sessions the host is running. */
  active: Accessor<ReadonlySet<string>>;
  /** Chats whose last read found OpenCode unavailable. */
  unavailable: Accessor<ReadonlyMap<string, unknown>>;
}

export class ChatHolds {
  /** Every open chat by session, whoever holds it. */
  readonly open = new Map<string, OpenChat>();
  /**
   * Each open session's page budget: it halves on the tunnel's `too_large` and lasts while the session's
   * timeline is open.
   */
  readonly pageLimits = new Map<string, number>();
  private readonly openVersion = signal(0);
  private readonly timelineRevisionSignals = new Map<string, { read: Accessor<number>; bump: () => void }>();
  private preload: { pull(): void; dispose(): void } | null = null;
  private preloadEnv: PreloadEnvironment = preloadEnvironment;
  private readonly preloadListeners = new Set<() => void>();
  private readonly screenReadListeners = new Set<() => void>();
  /**
   * Running sessions no screen holds, oldest first, each with the timeline kept open
   * for it: its events are the only copy of its reply so far.
   */
  private readonly lingering = new Map<string, SessionTimeline>();
  /** Idle chats a screen just left, kept resident (whole loaded range) up to `RESIDENT_SESSIONS`. */
  private readonly resident = new Map<string, SessionTimeline>();
  /** Running root chats let go because their read failed: not held again until their run ends. */
  private readonly refusedRunning = new Set<string>();
  /** What `holdRunning` last looked at, so a frame that changed neither skips it. */
  private runningSeen: { sessions: unknown; active: unknown; reduced: boolean; ready: boolean } | null = null;
  /** The stored pages of the chats a switch is likely to open next, read into memory (`warmStored`). */
  private warmed = new Map<string, CachedSession>();
  private readonly warming = new Set<string>();
  private disposed = false;

  constructor(
    private readonly host: HostStore,
    private readonly signals: HostSignals,
  ) {}

  dispose(): void {
    this.preload?.dispose();
    this.preload = null;
    this.disposed = true;
    this.lingering.clear();
    this.resident.clear();
    this.warmed.clear();
    for (const { timeline } of this.open.values()) timeline.dispose();
    this.open.clear();
    this.timelineRevisionSignals.clear();
    this.pageLimits.clear();
  }

  // ---- open chats ----

  /**
   * Opens (or shares) a session's timeline. Holders share one instance; each `openSession` must
   * be paired with one `timeline.release()` (typically in `cleanup`).
   */
  openSession(sessionID: string): SessionTimeline {
    const timeline = this.acquire(sessionID);
    timeline.setAway(false);
    // A screen took back a session this store kept live: the screen holds it now (`lingerLeft`).
    if (this.lingering.has(sessionID)) this.dropHeld(sessionID);
    this.queueLingerLeft();
    return timeline;
  }

  /** The open timeline of a session, if any holder has it open. */
  timeline(sessionID: string): SessionTimeline | undefined {
    this.openVersion();
    return this.open.get(sessionID)?.timeline;
  }

  /** Per-session timeline creation/removal revision: a status reads only its own session's. */
  private timelineRevision(id: string): number {
    let entry = this.timelineRevisionSignals.get(id);
    if (!entry) {
      const revision = signal(0);
      entry = { read: () => revision(), bump: () => revision.update((n) => n + 1) };
      this.timelineRevisionSignals.set(id, entry);
    }
    return entry.read();
  }

  private bumpTimelineRevision(id: string) {
    this.timelineRevisionSignals.get(id)?.bump();
  }

  /** The retry an open chat's running step waits for (tracked). */
  retry(id: string) {
    this.timelineRevision(id);
    return this.open.get(id)?.timeline.retry();
  }

  private acquire(sessionID: string): SessionTimeline {
    let entry = this.open.get(sessionID);
    if (!entry) {
      const holder: OpenChat = { timeline: null as unknown as SessionTimeline, refs: 0 };
      holder.timeline = new SessionTimeline(this.host, sessionID, () => this.releaseHolder(sessionID, holder, false));
      entry = holder;
      this.open.set(sessionID, entry);
      // A page `warmStored` read lands now (`seedKept` takes it), so a screen that opens the chat draws
      // its rows in its first frame.
      holder.timeline.start();
      this.openVersion.update((n) => n + 1);
      this.bumpTimelineRevision(sessionID);
    }
    this.resident.delete(sessionID);
    entry.refs++;
    return entry.timeline;
  }

  /**
   * Gives back one hold of a timeline. A screen can leave a running chat live or keep a settled
   * chat resident. `host`: this store lets its own hold go.
   */
  private releaseHolder(sessionID: string, holder: OpenChat, host: boolean) {
    holder.refs--;
    if (holder.refs > 0) return;
    const canHold = !host && !this.disposed && this.open.get(sessionID) === holder &&
      !this.host.events.isSessionRemoved(sessionID) &&
      !untracked(() => this.signals.unavailable().has(sessionID));
    if (canHold && untracked(() => this.runsLeft(sessionID))) {
      holder.refs = 1;
      this.lingering.set(sessionID, holder.timeline);
      holder.timeline.setAway(true);
      for (const id of [...this.lingering.keys()].slice(0, Math.max(0, this.lingering.size - LINGERING_SESSIONS))) this.dropHeld(id);
      this.queueLingerLeft();
      return;
    }
    const messages = untracked(holder.timeline.messages);
    if (canHold && untracked(holder.timeline.state) === "ready" && messages.length > 0 && isSettledPage(messages))
      this.residentLeft(sessionID, holder);
    else this.closeTimeline(sessionID, holder);
    if (!host) this.queueLingerLeft();
  }

  /** The chat leaves memory: its page is saved now, then it is disposed. */
  private closeTimeline(sessionID: string, holder: OpenChat) {
    this.host.saved.saveClosing(holder.timeline);
    holder.timeline.dispose();
    if (this.open.get(sessionID) === holder) {
      this.open.delete(sessionID);
      this.pageLimits.delete(sessionID);
    }
    this.openVersion.update((n) => n + 1);
    this.bumpTimelineRevision(sessionID);
    this.timelineRevisionSignals.delete(sessionID);
  }

  /**
   * A just-left idle chat stays resident, trimmed to its newest page or its reading place
   * down (`SessionTimeline.setAway`): a return shows it at once without a read. Bounded like the lingering set;
   * the oldest resident goes first.
   */
  private residentLeft(sessionID: string, holder: OpenChat) {
    holder.timeline.setAway(true);
    this.resident.delete(sessionID);
    this.resident.set(sessionID, holder.timeline);
    while (this.resident.size > RESIDENT_SESSIONS) {
      const oldest = this.resident.keys().next().value as string;
      this.resident.delete(oldest);
      const evicted = this.open.get(oldest);
      if (evicted && evicted.refs === 0) this.closeTimeline(oldest, evicted);
    }
  }

  /** Closes a chat kept only since its screen left it; whether there was one. */
  dropResident(sessionID: string): boolean {
    const holder = this.open.get(sessionID);
    if (!this.resident.delete(sessionID) || !holder) return false;
    this.closeTimeline(sessionID, holder);
    return true;
  }

  /** Lets go of a chat no screen shows whose read found OpenCode unavailable; whether it did. */
  dropUnread(sessionID: string, error: unknown): boolean {
    if (this.dropResident(sessionID)) return true;
    if (!this.lingering.has(sessionID) || this.screenHeld(sessionID)) return false;
    this.noteReadFailure(sessionID, error);
    return true;
  }

  /** The catalog was read or seeded: an open chat still on its first read shows its kept page if it is confirmed now. */
  seedKept(): void {
    for (const { timeline } of this.open.values()) timeline.seedKept();
  }

  // ---- pages read ahead ----

  /**
   * Keeps the newest page of the host's 20 newest main chats while the app is idle (cache/preload.ts;
   * the phones, core.ts). No-op without a tail store or when already running.
   */
  startPreload(env: PreloadEnvironment = preloadEnvironment): void {
    if (!this.host.saved.tails || this.preload || this.disposed) return;
    // `stored` reads the index: open it now.
    void this.host.saved.tails.open().catch(() => {});
    this.preloadEnv = env;
    this.preload = createRootPreload(this.preloadHost(), env);
    this.queueHoldRunning();
  }

  /** The catalog, the active sessions or the connection changed: the preload and the held chats look again. */
  notifyPreload(): void {
    for (const listener of [...this.preloadListeners]) listener();
    // The running root chats a phone holds follow the same changes (`holdRunning`).
    this.queueHoldRunning();
  }

  /**
   * A phone's sidebar opened: read the newest root chats that changed (`pull` in cache/preload.ts), and the
   * stored pages of the newest `WARM_ROOTS` into memory (`warmStored`), so a switch to one shows its rows in its first frame. No-op off the phones.
   */
  pullRoots(): void {
    if (!this.preload || this.disposed) return;
    this.preload.pull();
    this.warmStored(
      untracked(() => this.rootChats())
        .slice(0, WARM_ROOTS)
        .map((info) => info.id),
    );
  }

  /**
   * The sidebar's own chats, newest first: no subagents, archived chats or Side chats, which the sidebar
   * lists under their owners. What the preload reads, the sidebar's pull warms and a phone keeps live
   * while they run.
   */
  private rootChats(): SessionInfo[] {
    return this.host.sessions().filter((info) => !info.parentID && !info.time.archived && !this.host.sideChatOwner(info.id));
  }

  /**
   * Reads the stored pages of the chats a switch is likely to open next into memory: a switch to one shows
   * them in its first frame (`takeWarmed`). Read at the switch, the page came after the screen's first frame. Only pages
   * stored at the chat's current `time.updated`, of chats not already open; a page leaves memory
   * when a later call doesn't name its chat. The pages take at most `WARM_CHARS` together, newest
   * first: a chat whose page would pass it is read at its switch, as before. (A chat that opens
   * leaves the set at once, `takeWarmed`, so no open chat is ever in it.)
   */
  warmStored(ids: readonly string[]): void {
    const tails = this.host.saved.tails;
    if (!tails || this.disposed) return;
    let chars = 0;
    const keep = ids.filter((id) => {
      const size = tails.size(id) ?? 0;
      if (chars + size > WARM_CHARS) return false;
      chars += size;
      return true;
    });
    this.warmed = new Map([...this.warmed].filter(([id]) => keep.includes(id)));
    for (const id of keep) {
      const updated = untracked(() => this.host.session(id))?.time.updated;
      if (
        updated === undefined ||
        this.open.has(id) ||
        this.warming.has(id) ||
        this.warmed.get(id)?.info.time.updated === updated ||
        tails.stored(id) !== updated
      )
        continue;
      this.warming.add(id);
      void tails
        .get(id, updated)
        .then(
          (kept) => {
            if (kept && !this.disposed && !this.open.has(id)) this.warmed.set(id, kept);
          },
          // Unreadable: the switch reads it again, and reports nothing either.
          () => {},
        )
        .finally(() => this.warming.delete(id));
    }
  }

  /** The page `warmStored` read for the chat, taken out of memory, when it was stored at `updated` (`seedKept`). */
  takeWarmed(sessionID: string, updated: number): CachedSession | null {
    const kept = this.warmed.get(sessionID);
    this.warmed.delete(sessionID);
    return kept?.info.time.updated === updated ? kept : null;
  }

  /** The host's cache is being removed: the pages read ahead go too. */
  forgetWarmed(): void {
    this.warmed.clear();
  }

  /**
   * Whether opening the chat shows rows at once: it is open with messages (on a screen, held live or being warmed), or it is settled with a page kept in memory or
   * stored at its catalog entry's `time.updated`. A phone's drawer stays over a switch to such a chat
   * until its rows show (the sidebar's `holdMobileDrawerUntilShown`).
   */
  showsAtOnce(sessionID: string): boolean {
    return untracked(() => {
      const open = this.open.get(sessionID)?.timeline;
      if (open && open.messages().length > 0) return true;
      const updated = this.host.session(sessionID)?.time.updated;
      if (updated === undefined || this.signals.active().has(sessionID)) return false;
      const kept = this.warmed.get(sessionID);
      // A stored page shows once `seedKept` has read it, which the drawer's hold covers.
      if (!kept) return this.host.saved.tails?.stored(sessionID) === updated;
      return kept.messages.length > 0 && kept.info.time.updated === updated && isSettledPage(kept.messages);
    });
  }

  /** An open chat started a read for the screen: the preload's read in flight stops. */
  noteScreenRead(): void {
    for (const listener of [...this.screenReadListeners]) listener();
  }

  private preloadHost(): PreloadHost {
    return {
      // Preload targets: the sidebar's own chats (`rootChats`, no Side chats), less the
      // open ones. A chat whose family is open is not passed over: opening a subagent loads
      // only the subagent, so its root stays a target. Chats whose reconnect reads them
      // again for the cache (`keptReads`) are not skipped, and a page held in memory is not
      // counted as stored (`retained`): core writes each page to the tail store as it keeps it.
      targets: (limit) =>
        untracked(() => {
          const active = this.signals.active();
          // Opened chats hold the slots, and a preload takes only the rest (`TailStore.room`): with none free it
          // reads only the chats that have a page, to refresh it.
          const room = (this.host.saved.tails?.room() ?? 1) > 0;
          return this.rootChats()
            .slice(0, limit)
            .filter((info) => !this.open.has(info.id))
            .map((info) => ({ info, running: active.has(info.id), stored: this.host.saved.tails?.stored(info.id) }))
            .filter((target) => room || target.stored !== undefined);
        }),
      ready: () => untracked(() => this.host.appVisible() && this.host.connected() && this.host.phase() === "ready"),
      busy: () => [...this.open.values()].some(({ timeline }) => timeline.reading()),
      read: (sessionID, limit, signal) => this.host.readMessagePage({ sessionID, limit, order: "desc" }, signal),
      keep: (info, page) => {
        const current = untracked(() => this.host.session(info.id));
        if (!this.host.saved.tails || current?.time.updated !== info.time.updated || this.open.has(info.id) || untracked(() => this.signals.active()).has(info.id))
          return false;
        const messages = [...page.data].reverse().slice(-CACHE_MESSAGES);
        void this.host.saved.tails
          .put([{ info, messages, inbox: [], hasOlder: !!page.cursor.next || page.data.length > CACHE_MESSAGES }], true)
          .catch((failure: unknown) => console.warn("OpenCode stored chat pages could not be written", failure));
        return true;
      },
      subscribe: (listener) => {
        this.preloadListeners.add(listener);
        return () => this.preloadListeners.delete(listener);
      },
      onRead: (listener) => {
        this.screenReadListeners.add(listener);
        return () => this.screenReadListeners.delete(listener);
      },
    };
  }

  // ---- running chats kept live ----

  /**
   * The running root chats a phone keeps live, newest first, at most `LINGERING_SESSIONS`: the sidebar's own
   * chats, never subagents. None off the phones (no preload) or under Low Data Mode or Data Saver, and none
   * whose held read failed until its run ends (`refusedRunning`).
   */
  private runningRoots(): string[] {
    // While the host is away a status is unknown: the chats that started running meanwhile join once it is back.
    if (!this.preload || this.preloadEnv.reducedData() || !this.host.connected()) return [];
    const active = this.signals.active();
    return this.rootChats()
      .filter((info) => active.has(info.id) && !this.refusedRunning.has(info.id) && !this.host.events.isSessionRemoved(info.id))
      .slice(0, LINGERING_SESSIONS)
      .map((info) => info.id);
  }

  /** A screen (or a row's warm) holds the session's timeline: refs beyond the one this store keeps. */
  private screenHeld(sessionID: string): boolean {
    const entry = this.open.get(sessionID);
    return !!entry && entry.refs > (this.lingering.has(sessionID) ? 1 : 0);
  }

  /** A left session stays live while it runs: known, not deleted, not idle. */
  private runsLeft(sessionID: string): boolean {
    if (this.host.events.isSessionRemoved(sessionID)) return false;
    const type = this.host.sessionStatus(sessionID)?.type;
    return type !== undefined && type !== "idle";
  }

  private forgetEndedRefusals() {
    for (const id of this.refusedRunning) if (this.host.sessionStatus(id)?.type === "idle") this.refusedRunning.delete(id);
  }

  /** A change of what the screens hold (`select`): the held sessions are looked at again after it. */
  private readonly queueLingerLeft = coalesced(() => {
    if (!this.disposed) untracked(() => this.lingerLeft());
  });

  /**
   * At a change of what the screens hold, a held session leaves once a screen holds it again, it was deleted or it is idle (a status unknown while the stream is away keeps
   * it); on a phone each running root chat no screen holds joins; beyond `LINGERING_SESSIONS` the
   * oldest leave. A session joins once, so its read and its events carry it from then on.
   *
   * The running root chats join oldest first, so the trim drops the chat that ran longest ago.
   * Newest first, the trim would drop the newest held chat once seven run, and it would join and be read again
   * at the next change.
   */
  private lingerLeft() {
    this.forgetEndedRefusals();
    const kept = [...this.lingering.keys()].filter(
      (id) => !this.screenHeld(id) && !this.host.events.isSessionRemoved(id) && this.host.sessionStatus(id)?.type !== "idle",
    );
    for (const id of this.runningRoots().reverse()) if (!this.screenHeld(id) && !kept.includes(id)) kept.push(id);
    const next = kept.slice(Math.max(0, kept.length - LINGERING_SESSIONS));
    for (const id of [...this.lingering.keys()]) if (!next.includes(id)) this.dropHeld(id);
    for (const id of next) {
      if (this.lingering.has(id)) continue;
      const timeline = this.acquire(id);
      this.lingering.set(id, timeline);
      timeline.setAway(true);
    }
  }

  private queueHoldRunning() {
    if (this.preload && !this.disposed) this.holdRunningSoon();
  }
  private readonly holdRunningSoon = coalesced(() => {
    if (!this.disposed) untracked(() => this.holdRunning());
  });

  /**
   * A root chat that starts running joins at once, and one that ends leaves with the next change, as a session left does. It waits while the host is away: a chat that
   * started running meanwhile joins once the host is back.
   */
  private holdRunning() {
    const seen = {
      sessions: this.signals.sessions(),
      active: this.signals.active(),
      reduced: this.preloadEnv.reducedData(),
      ready: this.host.connected() && this.host.phase() === "ready",
    };
    const last = this.runningSeen;
    if (last && last.sessions === seen.sessions && last.active === seen.active && last.reduced === seen.reduced && last.ready === seen.ready) return;
    this.runningSeen = seen;
    if (!seen.ready) return;
    this.forgetEndedRefusals();
    if (this.runningRoots().every((id) => this.lingering.has(id) || this.screenHeld(id))) return;
    this.lingerLeft();
  }

  /** Lets a held session go: its timeline closes unless a screen holds it. */
  private dropHeld(sessionID: string) {
    if (!this.lingering.delete(sessionID)) return;
    const entry = this.open.get(sessionID);
    if (entry) this.releaseHolder(sessionID, entry, true);
  }

  /**
   * A read of an open chat failed, as the host answered (`SessionTimeline.load`). A held session no
   * screen shows fails only itself: it is let go, and a running one is not held again until its run ends. A return reads it as any chat.
   */
  noteReadFailure(sessionID: string, failure: unknown): void {
    if (!this.lingering.has(sessionID) || this.screenHeld(sessionID)) return;
    console.warn(`OpenCode held chat ${sessionID} could not be read; it is let go`, failure);
    const type = untracked(() => this.host.sessionStatus(sessionID))?.type;
    if (type !== undefined && type !== "idle") this.refusedRunning.add(sessionID);
    this.dropHeld(sessionID);
  }

  /** The sessions kept live without a screen (`lingering`), oldest first (tests, diagnostics). */
  heldSessions(): readonly string[] {
    return [...this.lingering.keys()];
  }
}
