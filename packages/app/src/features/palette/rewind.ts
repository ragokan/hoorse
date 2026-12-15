// "Rewind latest turn" and "Rewind latest turn and files", listed for the session on the route while its
// screen offers a rewind. The screen's handler comes from `openSessionRewind` (src/features/session) and
// the session stream's gates from the Core and the shell.
import { activeSidePanelScope, paneFocused, route, sessionActionState } from "../../app";
import { canOfferLatestRewind, errorMessage, LATEST_TURN_CHANGED, rewindConfirmation, type Core } from "../../core";
import { confirmDialog, toast } from "../../ui";
import { openSessionRewind } from "../session";
import { commandContext, type CommandContext } from "./context";
import type { CommandCenterContribution } from "./logic/contributions";
import { buildRewindContributions } from "./logic/feature-contributions";

/**
 * The message the rows target now (`LatestTurnActions` `targetIn`), or undefined while the session can't
 * rewind. Reactive.
 *
 * `enableLatestRewind` is `canOfferLatestRewind(framed, sync !== null, staged)`: a desktop session screen is
 * always framed, and the timeline's sync state (timeline/sync-status.tsx) is only set while the host is
 * disconnected, its snapshot isn't ready or the history isn't read, which the handler and `targetIn`'s
 * checks below rule out already.
 */
export function rewindTarget(core: Core, context: CommandContext): string | undefined {
  const current = route();
  const sessionID = context.sessionID;
  // A read-only open (History's `?archived=1`) or an archived session has no rewind.
  if (current.kind !== "session" || current.archived || !sessionID || context.archived) return undefined;
  // `onRevertUserMessage`: the session screen on this session offers its rewind (it takes writes, its composer
  // isn't sending a prompt, the host is connected and no turn runs: `actionsWritable` + `host.canRewind`).
  if (!openSessionRewind({ hostId: context.serverId, sessionId: sessionID })) return undefined;
  const host = core.host(context.serverId);
  // The session screen holds the timeline open; without it there is no stream to rewind.
  const timeline = host?.timeline(sessionID);
  if (!host || !timeline) return undefined;
  // enableLatestRewind: nothing staged (the staged revert notice asks for a rewind from a message instead).
  if (!canOfferLatestRewind(true, host.phase() === "syncing", timeline.stagedRevert())) return undefined;
  // canRewind: the chat pane has the focus and no session action (another rewind) is pending.
  if (!paneFocused(activeSidePanelScope(), "chat")) return undefined;
  if (sessionActionState({ hostId: context.serverId, sessionId: sessionID }).pending !== null) return undefined;
  // targetIn: no turn in the stream, the host's snapshot and the history read.
  if (timeline.stream().running || host.phase() !== "ready" || timeline.state() !== "ready") return undefined;
  return timeline.latestRewindTarget();
}

/** The two rows for the route's session, or none (`useCommandCenterActions` with `enabled: !!target`). */
export function rewindContributions(core: Core, context: CommandContext): CommandCenterContribution[] {
  const target = rewindTarget(core, context);
  const hostId = context.serverId;
  const sessionID = context.sessionID;
  if (!target || !sessionID) return [];
  return buildRewindContributions(target, (messageID, files) => void runRewind(core, hostId, sessionID, messageID, files));
}

/**
 * The rows' `run`: the target must still be the latest turn, the user confirms, and it is checked again
 * before the rewind (the confirmation can outlast a new turn).
 */
async function runRewind(core: Core, hostId: string, sessionID: string, messageID: string, files: boolean): Promise<void> {
  // The source's `live` ref: the session's stream is still mounted (here: still the route's, still open).
  const live = () => {
    const context = commandContext(core);
    return context.serverId === hostId && context.sessionID === sessionID;
  };
  const readTarget = () => (live() ? rewindTarget(core, commandContext(core)) : undefined);
  if (readTarget() !== messageID) return;
  try {
    const confirmed = await confirmDialog(rewindConfirmation(files));
    if (!confirmed || !live()) return;
    if (readTarget() !== messageID) {
      toast.error(LATEST_TURN_CHANGED);
      return;
    }
    // The session screen's `revertUserMessage`: the session's "Rewinding" action (one at a time, its failure
    // the session's action error), then the prompt back into an empty composer, the stream at the bottom and
    // the composer focused.
    const rewind = openSessionRewind({ hostId, sessionId: sessionID });
    if (!rewind) return;
    await rewind(messageID, files);
  } catch (error) {
    toast.error(errorMessage(error));
  }
}