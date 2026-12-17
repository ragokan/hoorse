// A session's context window as OpenCode reports it (`GET /api/experimental/session/:id/context/usage`, 2.6.0 and later):
// the prompt it measured, the window and the point where it compacts. The composer's meter shows it. One read when the
// session opens and again when a turn ends, a compaction ends, the model changes or a rewind moves; each step's own usage
// (`session.step.ended`) moves `measured` in between, so nothing polls and a running turn's meter still grows.
import type { Accessor } from "nsh";
import { ApiError } from "../api";
import { bindToHost, ExtResource, type ReadState, type Retainable } from "../ext/resource";
import type { EventFrame } from "../transport";
import type { OpenCodeEvent } from "../types";
import type { HostStore } from "./host-store";

/** The `window` of OpenCode's context usage: what the meter needs of it. */
export interface ContextWindow {
  /** The newest step's prompt: input plus cache reads and writes. 0 before the first step. */
  measured: number;
  /** The prompt the model takes; 0 when OpenCode does not know the model. */
  limit: number;
  /** The prompt size where OpenCode starts compacting. */
  compactionTrigger?: number;
}

/** Null: the host has no such route (OpenCode before 2.6.0, or a daemon from before it was allowed). */
export type ContextWindowRead = ContextWindow | null;

/** Events that make the window stale: a turn or compaction ended, the model or a rewind changed what it measures. */
const READ_AGAIN = new Set([
  "session.execution.succeeded",
  "session.execution.failed",
  "session.execution.interrupted",
  "session.compaction.ended",
  "session.model.selected",
  "session.revert.staged",
  "session.revert.cleared",
  "session.revert.committed",
]);

const count = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0);

/** The window's fields in the reply, or undefined for a reply without one. */
function windowOf(reply: unknown): ContextWindow | undefined {
  const window = (reply as { data?: { window?: Record<string, unknown> } } | undefined)?.data?.window;
  if (!window || typeof window !== "object") return undefined;
  const trigger = count(window["compactionTrigger"]);
  return { measured: count(window["measured"]), limit: count(window["limit"]), ...(trigger > 0 ? { compactionTrigger: trigger } : {}) };
}

/** The route is not there: OpenCode before 2.6.0 answers 404, a daemon from before the allowlist entry refuses it. */
export function isContextUsageMissing(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 404 || error.code === "not_allowed");
}

/** A step's prompt, as OpenCode measures it (`SessionCompaction.promptTokens`); 0 for an event without tokens. */
function stepPrompt(event: OpenCodeEvent, sessionID: string): number {
  if (event.type !== "session.step.ended") return 0;
  const data = event.data as { sessionID?: unknown; tokens?: { input?: unknown; cache?: { read?: unknown; write?: unknown } } } | undefined;
  if (data?.sessionID !== sessionID || !data.tokens) return 0;
  return count(data.tokens.input) + count(data.tokens.cache?.read) + count(data.tokens.cache?.write);
}

export class SessionContextWindow implements Retainable {
  private readonly resource: ExtResource<ContextWindowRead>;
  private consumers = 0;
  private stops: (() => void)[] = [];
  /** The host answered the route as missing: later reads of this session ask nothing. */
  private missing = false;

  constructor(
    private readonly host: HostStore,
    readonly sessionID: string,
  ) {
    this.resource = new ExtResource<ContextWindowRead>("context usage", async (signal) => {
      if (this.missing) return null;
      try {
        // `topItems: 1`: the buckets are not shown, and the route offers no smaller answer.
        const reply = await host.api.native("GET", `/api/experimental/session/${sessionID}/context/usage`, { query: { topItems: "1" }, signal });
        const window = windowOf(reply);
        if (!window) throw new ApiError("Unexpected context usage reply", 0);
        return window;
      } catch (error) {
        if (!isContextUsageMissing(error)) throw error;
        this.missing = true;
        return null;
      }
    });
  }

  /** The read (tracked): `data` is the window, null for a host without the route, undefined before the first answer. */
  readonly state: Accessor<ReadState<ContextWindowRead>> = () => this.resource.state();

  retain(): () => void {
    if (++this.consumers === 1) {
      this.stops.push(this.host.events.leaseSession(this.sessionID));
      const ownEvent = (event: OpenCodeEvent) => READ_AGAIN.has(event.type) && (event.data as { sessionID?: unknown } | undefined)?.sessionID === this.sessionID;
      // A resumed stream replays what it missed (a step's usage included), so only a reset reads again.
      const binding = bindToHost(this.host, [this.resource], { events: ownEvent, followStream: true });
      this.stops.push(() => binding.release(), this.host.events.subscribe((frame) => this.onFrame(frame)), this.resource.retain());
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (--this.consumers > 0) return;
      for (const stop of this.stops.splice(0)) stop();
    };
  }

  /** A step's own usage is the newest prompt: show it now, and let the turn's end read the rest. */
  private onFrame(frame: EventFrame) {
    if (frame.type !== "event") return;
    const measured = stepPrompt(frame.event, this.sessionID);
    if (measured > 0) this.resource.patch((window) => (window && window.measured !== measured ? { ...window, measured } : window));
  }

  /** Reads again (a retry). */
  refresh(): Promise<void> {
    return this.resource.refresh();
  }

  dispose() {
    for (const stop of this.stops.splice(0)) stop();
    this.consumers = 0;
    this.resource.dispose();
  }
}
