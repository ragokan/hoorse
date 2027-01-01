// The Work card feature's entry points. The shell (H4) imports only from here.
//   Contract: ~/.local/state/hoorse/work-card/INTERFACES.md §6
import { computed, effect } from "nsh";
import { trustme } from "#trustme";
import { isCompact, whileAppDataActive } from "../../app";
import { householdChrome } from "../../app/layout/household-chrome";
import { useCore } from "../../core";
import { hostAutomations } from "../../core/ext";
import { emptyWorkModel, workModel, type WorkModel } from "./store";

export { WorkCard } from "./card";
export { WorkColumn } from "./column";
export { WorkSheet } from "./sheet";
export { stateColor } from "./format";
export { LinkRowStatusValue } from "./link-row";
export { workModel, type WorkModel } from "./store";
export { cardHidden, setCardHidden, workCardStateReady } from "./card-state";
export {
  workPlacement,
  workButtonAction,
  workCardWidth,
  workColumnFits,
  type WorkPlacement,
  type WorkPlacementInput,
} from "./layout";

/**
 * On a phone (the compact layout) the Work sheet lists the session's tasks, as the column does on a wide window, and the
 * composer has no Tasks pill. A household chat shows no task list: its steps say what is being done.
 */
export const workSheetListsTasks = (): boolean => isCompact() && householdChrome().codingTools;

/**
 * The session's Work summary for the header's Work button and the phone's Work pill: the count of open needs that block the agent (not `needs_user` items),
 * whether there is content to show, and the model itself. Call in a component body (needs the
 * Core context); the model is shared per host and session. The count and the content are memos made
 * here, owned by the calling component: the shared model derives with plain accessors (store.ts).
 *
 * It also holds the host's list of automations while the app is seen: the card's Automations section and `hasContent` read
 * it. It is one list for every session, read when it is first held and again on each return to it (a session opened, the app
 * back in front) and when the session's run ends (`observe`); nothing polls, as on the Automations screen.
 */
export function useWorkSummary(
  hostId: string,
  sessionId: string,
): { count: () => number; hasContent: () => boolean; model: () => WorkModel } {
  const core = useCore();
  const model = (): WorkModel => {
    const host = core.host(hostId);
    return host ? workModel(host, sessionId) : emptyWorkModel();
  };
  // Observing reads work.state, so a session that only has a repository learns it has content.
  effect(() => model().observe());
  whileAppDataActive(() => {
    // A folder's panel has no session (an empty id) and so no card to list them in.
    const host = trustme === null && sessionId ? core.host(hostId) : undefined;
    if (!host) return;
    const list = hostAutomations(host).list();
    const release = list.retain();
    // A value already there may be old: read it again (a first hold has none, and its own read starts with the hold).
    if (list.phase() === "ready") void list.refresh();
    return release;
  });
  const count = computed(() => model().count());
  const hasContent = computed(() => model().hasContent());
  return { count, hasContent, model };
}
