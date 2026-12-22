// The session screen's rewind and fork handlers. Rewind: the prompt and its attachments go back into an empty
// composer, the stream follows to the bottom. Transcript fork: a new-session draft in the session's folder with
// "Chat history.txt" attached and the composer's agent, model and permissions. Each runs as the session's
// action, which owns its error feedback.
import { signal, untracked } from "nsh";
import { navigate, runAction, runSessionAction, type RouteOf, type SessionRef } from "../../app";
import { type HostStore, type PermissionRule, type ModelRef, type SessionInfo } from "../../core";
import { prepareNewSessionDraft } from "../composer";
import { draftForAttachment } from "../composer/draft";
import { type AssistantForkMode, describeTranscriptTool } from "../timeline";

/** Rewinds to the delivered prompt `messageID` (`files`: "Rewind conversation and files"). */
export type RewindHandler = (messageID: string, files: boolean) => Promise<void>;
export type ForkTurnHandler = (boundaryMessageId: string, mode: AssistantForkMode) => Promise<void>;

/** The session actions the reply's fork menu shows through: none, or its own (screen.tsx `FORK_ACTIONS`). */
const FORK_ACTIONS = new Set<string | null>([null, "Forking session", "Preparing transcript"]);

export function forkMenuShown(pending: string | null): boolean {
  return FORK_ACTIONS.has(pending);
}

/** A draft for a caller that only reads or edits the session's composer text (its mounted prompt stays). */
function composerDraft(ref: SessionRef) {
  return draftForAttachment(ref.hostId, ref.sessionId);
}

/** `actionsWritable`: the session takes writes and its composer isn't sending a prompt. */
export function composerSending(ref: SessionRef): boolean {
  return composerDraft(ref).submission().kind === "sending";
}

export function sessionRewindHandler(input: { host: HostStore; ref: SessionRef; scrollToBottom: () => void }): RewindHandler {
  const { host, ref } = input;
  return async (messageID, files) => {
    const result = await runSessionAction(ref, "Rewinding", async () => {
      const draft = composerDraft(ref);
      // Only an empty composer takes the prompt back, text and files: a draft of the user's is not mixed with it.
      const empty = () => !draft.getSnapshot().text && !draft.getSnapshot().files.length;
      // A prompt sent now lands before the revert commits, which then deletes it or fails: Send and Queue wait, and
      // the draft stays.
      const release = draft.hold();
      try {
        const rewound = await host.rewind(ref.sessionId, messageID, files, { attachments: empty() });
        if (!rewound) return false;
        if (empty()) {
          draft.replaceText(rewound.text);
          if (rewound.files.length) draft.addFiles(rewound.files);
        }
        input.scrollToBottom();
        return true;
      } finally {
        release();
      }
    });
    if (result.ok && result.value) runAction("message-input.focus");
  };
}


export function sessionForkHandler(input: {
  host: HostStore;
  ref: SessionRef;
  info: () => SessionInfo | undefined;
  /** The composer's committed agent, model and permissions (screen.tsx `liveSelection`). */
  selection: () => { agent?: string; model?: ModelRef | null; permissions?: PermissionRule[] };
  writable: () => boolean;
}): ForkTurnHandler {
  const { host, ref } = input;
  return async (boundaryMessageId, mode) => {
    if (!untracked(input.writable)) return;
    if (mode === "transcript") {
      const session = untracked(input.info);
      if (!session) return;
      const selection = untracked(input.selection);
      const result = await runSessionAction(ref, "Preparing transcript", async (): Promise<RouteOf<"new">> => {
        const { file } = await host.forkTranscript(ref.sessionId, boundaryMessageId, { describeTool: describeTranscriptTool });
        // A fresh draft of its own with the transcript and `buildDraftAgentSetup`'s setup: the composer's selection,
        // else the session's own.
        return prepareNewSessionDraft({
          hostId: ref.hostId,
          folder: session.location.directory,
          attachments: [file],
          setup: {
            agent: selection.agent ?? session.agent,
            model: selection.model ?? session.model,
            permissions: selection.permissions ?? session.permissions,
          },
        });
      });
      if (result.ok) navigate(result.value);
      return;
    }
    const result = await runSessionAction(ref, "Forking session", () => host.forkReply(ref.sessionId, boundaryMessageId));
    if (result.ok) navigate({ kind: "session", hostId: ref.hostId, sessionId: result.value.id });
  };
}

// ---- the open session's rewind, for the command center ----

// One per session: the screen on it provides its handler.
const rewinders = signal<ReadonlyMap<string, () => RewindHandler | undefined>>(new Map());
const keyOf = (ref: SessionRef) => JSON.stringify([ref.hostId, ref.sessionId]);

/**
 * The rewind the session screen on `ref` offers now: undefined while no screen shows it, it takes no writes, its
 * composer is sending or a turn runs (`revertUserMessage`). Reactive. After the rewind the prompt goes back into the
 * empty composer, the stream scrolls to the bottom and the composer takes the focus. For the command
 * center's "Rewind latest turn" rows (src/features/palette/rewind.ts).
 */
export function openSessionRewind(ref: SessionRef): RewindHandler | undefined {
  return rewinders().get(keyOf(ref))?.();
}

/** The screen's handler until the remover runs. */
export function provideSessionRewind(ref: SessionRef, handler: () => RewindHandler | undefined): () => void {
  const key = keyOf(ref);
  rewinders.set(new Map(untracked(rewinders)).set(key, handler));
  return () => {
    if (untracked(rewinders).get(key) !== handler) return;
    const next = new Map(untracked(rewinders));
    next.delete(key);
    rewinders.set(next);
  };
}