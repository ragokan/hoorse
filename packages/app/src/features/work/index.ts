// The Work card feature's entry points. The shell (H4) imports only from here.
//   Contract: ~/.local/state/hoorse/work-card/INTERFACES.md §6
import { computed, effect } from "nsh";
import { useCore } from "../../core";
import { emptyWorkModel, workModel, type WorkModel } from "./store";

export { WorkCard } from "./card";
export type { WorkCardProps, WorkVariant } from "./card";
export type { WorkModel } from "./store";
export { cardHidden, setCardHidden, workCardStateReady } from "./card-state";
export {
  workPlacement,
  workButtonAction,
  WORK_CARD_WIDTH,
  WORK_CARD_RIGHT,
  WORK_CARD_TOP,
  WORK_CARD_GAP,
  WORK_MIN_TRANSCRIPT,
  WORK_COLUMN_THRESHOLD,
  type WorkPlacement,
  type WorkButtonAction,
  type WorkPlacementInput,
} from "./layout";

/**
 * The session's Work summary for the shell's Work tab and header button: the count of open needs,
 * whether there is content to show, and the model itself. Call in a component body (needs the
 * Core context); the model is shared per host and session. The count and the content are memos made
 * here, owned by the calling component: the shared model derives with plain accessors (store.ts).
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
  const count = computed(() => model().count());
  const hasContent = computed(() => model().hasContent());
  return { count, hasContent, model };
}
