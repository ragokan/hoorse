// `ChatFindModel`: the query (searched 120 ms after the last keystroke), the host's match locations across the
// whole chat, the message a match lives in and the position "n of m" across every message.
import { signal } from "nsh";

/** A message that contains the query; `count` is replaced by the rendered count once it was revealed. */
export interface ChatFindLocation {
  itemID: string;
  count: number;
}

export interface ChatSearchPage {
  epoch: string;
  locations: ChatFindLocation[];
}

/**
 * Why a search stopped, so the widget can say something true. `connection` is the host call itself
 * failing, `historyChanged` is the timeline moving under a result set, and `reveal` is a located match
 * that never made it onto the screen.
 */
export type ChatFindFailure = "connection" | "historyChanged" | "reveal";

class ChatFindFailureError extends Error {
  constructor(readonly failure: ChatFindFailure) {
    super(`Chat find failed: ${failure}`);
  }
}

function tagged<T>(failure: ChatFindFailure, operation: Promise<T>): Promise<T> {
  return operation.catch((cause: unknown) => {
    throw cause instanceof ChatFindFailureError ? cause : new ChatFindFailureError(failure);
  });
}

export interface ChatFindSnapshot {
  open: boolean;
  query: string;
  phase: "idle" | "searching" | "loading" | "ready" | "error";
  selectedItemId: string | null;
  /** Position across the whole chat: the search scope, not the selected message. */
  occurrence: number;
  count: number;
  failure: ChatFindFailure | null;
}

export interface ChatFindOperations {
  search(query: string, signal: AbortSignal): Promise<ChatSearchPage>;
  load(epoch: string, itemID: string, signal: AbortSignal): Promise<unknown>;
  reveal(itemId: string, query: string, occurrence: number, signal: AbortSignal): Promise<{ occurrence: number; count: number }>;
  clear(): void;
}

/** The widget's status line (index.web.tsx). */
export function chatFindStatus(state: ChatFindSnapshot): string {
  if (state.phase === "searching") return "Searching…";
  if (state.phase === "loading") return "Loading…";
  if (state.phase === "error") return "Failed";
  if (state.query.trim()) return state.count ? `${state.occurrence + 1} of ${state.count}` : "No matches";
  return "";
}

export const CHAT_FIND_FAILURE_TEXT: Record<ChatFindFailure, string> = {
  connection: "Could not search this chat. Check the host connection and retry.",
  historyChanged: "The chat changed while searching. Search again.",
  reveal: "Could not show this match. Retry.",
};

const IDLE: ChatFindSnapshot = {
  open: false,
  query: "",
  phase: "idle",
  selectedItemId: null,
  occurrence: 0,
  count: 0,
  failure: null,
};

export class ChatFindModel {
  private readonly stateSignal = signal<ChatFindSnapshot>(IDLE);
  private historyListeners = new Set<() => void>();
  private items: readonly { id: string }[] = [];
  private epoch: string | null = null;
  private resultEpoch: string | null = null;
  private locations: ChatFindLocation[] = [];
  private current = -1;
  private inMessage = { occurrence: 0, count: 0 };
  private abort = new AbortController();
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly operations: ChatFindOperations) {}

  /** The widget's state (tracked). */
  readonly state = () => this.stateSignal();

  private get snapshot() {
    return this.stateSignal();
  }

  private publish(change: Partial<ChatFindSnapshot>) {
    this.stateSignal.set({ ...this.snapshot, ...change });
  }

  private cancel() {
    this.abort.abort();
    this.abort = new AbortController();
    clearTimeout(this.timer);
    this.operations.clear();
  }

  readonly open = () => {
    if (this.snapshot.open) return;
    this.publish({ open: true });
    if (this.snapshot.query) this.setQuery(this.snapshot.query);
  };

  readonly close = () => {
    this.cancel();
    this.publish({ open: false, phase: "idle", selectedItemId: null, count: 0, failure: null });
  };

  readonly setQuery = (query: string) => {
    this.cancel();
    this.locations = [];
    this.resultEpoch = null;
    this.current = -1;
    this.inMessage = { occurrence: 0, count: 0 };
    this.publish({ query, phase: query.trim() ? "searching" : "idle", selectedItemId: null, occurrence: 0, count: 0, failure: null });
    if (!query.trim()) return;
    const signal = this.abort.signal;
    this.timer = setTimeout(() => void this.search(signal), 120);
  };

  readonly retry = () => this.setQuery(this.snapshot.query);

  private fail(error: unknown, signal: AbortSignal) {
    if (signal.aborted) return;
    this.cancel();
    this.publish({
      phase: "error",
      selectedItemId: null,
      // An untagged failure is a bug here; `connection` is the least misleading thing to say about one.
      failure: error instanceof ChatFindFailureError ? error.failure : "connection",
    });
  }

  private async search(signal: AbortSignal) {
    try {
      const result = await tagged("connection", this.operations.search(this.snapshot.query, signal));
      if (signal.aborted) return;
      if (this.epoch !== null && result.epoch !== this.epoch) throw new ChatFindFailureError("historyChanged");
      this.resultEpoch = result.epoch;
      this.locations = result.locations;
      await this.navigate(0, 1, signal);
    } catch (error) {
      this.fail(error, signal);
    }
  }

  /** The timeline's epoch and loaded items (call on every change). */
  updateHistory(epoch: string | null, items: readonly { id: string }[]) {
    if (this.resultEpoch !== null && epoch !== null && epoch !== this.resultEpoch && this.snapshot.open)
      this.fail(new ChatFindFailureError("historyChanged"), this.abort.signal);
    this.epoch = epoch;
    this.items = items;
    for (const listener of [...this.historyListeners]) listener();
  }

  private target(location: ChatFindLocation): { id: string } | null {
    const item = this.items.find((candidate) => candidate.id === location.itemID);
    return item ? { id: item.id } : null;
  }

  private waitForTarget(location: ChatFindLocation, signal: AbortSignal): Promise<{ id: string }> {
    return new Promise((resolve, reject) => {
      const finish = (target?: { id: string }) => {
        clearTimeout(timeout);
        this.historyListeners.delete(check);
        signal.removeEventListener("abort", cancelled);
        if (target) resolve(target);
        else reject(new ChatFindFailureError("reveal"));
      };
      const check = () => {
        const target = this.target(location);
        if (target) finish(target);
      };
      const cancelled = () => finish();
      const timeout = setTimeout(() => finish(), 5000);
      this.historyListeners.add(check);
      signal.addEventListener("abort", cancelled, { once: true });
      if (signal.aborted) cancelled();
      else check();
    });
  }

  private async navigate(index: number, direction: 1 | -1, signal: AbortSignal) {
    const epoch = this.resultEpoch;
    if (epoch === null) return;
    this.publish({ phase: "loading", failure: null });
    let remaining = this.locations.length;
    while (remaining-- > 0 && this.locations.length) {
      index = (index + this.locations.length) % this.locations.length;
      const location = this.locations[index]!;
      let target = this.target(location);
      if (!target) {
        await tagged("connection", this.operations.load(epoch, location.itemID, signal));
        if (signal.aborted) return;
        target = await this.waitForTarget(location, signal);
      }
      if (signal.aborted) return;
      this.publish({ selectedItemId: target.id });
      const result = await tagged("reveal", this.operations.reveal(target.id, this.snapshot.query, direction === 1 ? 0 : -1, signal));
      if (signal.aborted) return;
      if (result.count) {
        this.current = index;
        this.publish({ phase: "ready", ...this.position(location, result) });
        return;
      }
      this.locations.splice(index, 1);
      if (direction === -1) index--;
    }
    this.operations.clear();
    this.publish({ phase: "ready", selectedItemId: null, count: 0, occurrence: 0 });
  }

  private position(location: ChatFindLocation, revealed: { occurrence: number; count: number }) {
    this.inMessage = revealed;
    location.count = revealed.count;
    let before = 0;
    let total = 0;
    for (const candidate of this.locations) {
      if (candidate === location) before = total;
      total += candidate.count;
    }
    return { occurrence: before + revealed.occurrence, count: total };
  }

  private async move(direction: 1 | -1) {
    if (this.snapshot.phase !== "ready" || !this.snapshot.count) return;
    this.cancel();
    const signal = this.abort.signal;
    try {
      const occurrence = this.inMessage.occurrence + direction;
      const selected = this.snapshot.selectedItemId;
      if (occurrence >= 0 && occurrence < this.inMessage.count && selected) {
        this.publish({ phase: "loading" });
        const result = await tagged("reveal", this.operations.reveal(selected, this.snapshot.query, occurrence, signal));
        if (signal.aborted) return;
        if (result.count) {
          this.publish({ phase: "ready", selectedItemId: selected, ...this.position(this.locations[this.current]!, result) });
          return;
        }
      }
      await this.navigate(this.current + direction, direction, signal);
    } catch (error) {
      this.fail(error, signal);
    }
  }

  readonly next = () => void this.move(1);
  readonly previous = () => void this.move(-1);

  dispose() {
    this.cancel();
    this.historyListeners.clear();
  }
}
