// A session's context window as OpenCode reports it (`GET /api/experimental/session/:id/context/usage`):
// the prompt it measured, the window and the point where it compacts. The composer's meter shows it. One read when the
// session opens and again when a turn ends, a compaction ends, the model changes or a rewind moves; each step's own usage
// (`session.step.ended`) moves `measured` in between, so nothing polls and a running turn's meter still grows.
import type { Accessor } from "nsh";
import { ApiError } from "../api";
import { ExtResource, HostResources, type ReadState, type Retainable } from "../ext/resource";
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

/** A step's prompt, as OpenCode measures it (`SessionCompaction.promptTokens`); 0 for an event without tokens. */
function stepPrompt(event: OpenCodeEvent, sessionID: string): number {
  if (event.type !== "session.step.ended") return 0;
  const data = event.data as { sessionID?: unknown; tokens?: { input?: unknown; cache?: { read?: unknown; write?: unknown } } } | undefined;
  if (data?.sessionID !== sessionID || !data.tokens) return 0;
  return count(data.tokens.input) + count(data.tokens.cache?.read) + count(data.tokens.cache?.write);
}

export class SessionContextWindow implements Retainable {
  private readonly resource: ExtResource<ContextWindow>;
  private readonly binding: HostResources;

  constructor(host: HostStore, sessionID: string) {
    this.resource = new ExtResource<ContextWindow>("context usage", async (signal) => {
      // `topItems: 1`: the buckets are not shown, and the route offers no smaller answer.
      const reply = await host.api.native("GET", `/api/experimental/session/${sessionID}/context/usage`, { query: { topItems: "1" }, signal });
      const window = windowOf(reply);
      if (!window) throw new ApiError("Unexpected context usage reply", 0);
      return window;
    });
    // A resumed stream replays what it missed (a step's usage included), so only a reset reads again.
    this.binding = new HostResources(host, [this.resource], {
      session: sessionID,
      followStream: true,
      events: (event) => READ_AGAIN.has(event.type) && (event.data as { sessionID?: unknown } | undefined)?.sessionID === sessionID,
      // A step's own usage is the newest prompt: show it now, and let the turn's end read the rest.
      onEvent: (event) => {
        const measured = stepPrompt(event, sessionID);
        if (measured > 0) this.resource.patch((window) => (window && window.measured !== measured ? { ...window, measured } : window));
      },
    });
  }

  /** The read (tracked): `data` is the window, undefined before the first answer. */
  readonly state: Accessor<ReadState<ContextWindow>> = () => this.resource.state();

  retain(): () => void {
    return this.binding.retain();
  }

  /** Reads again (a retry). */
  refresh(): Promise<void> {
    return this.resource.refresh();
  }

  dispose() {
    this.binding.dispose();
  }
}
