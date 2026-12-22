// Runs History's bulk actions on the selection (check, confirm where it cannot be undone, then the calls
// with progress); a failed session stays selected, and a report lives until dismissed or the next action starts.
import { effect, signal } from "nsh";
import type { Core, SessionNode } from "../../core";
import { confirmDialog, toast } from "../../ui";
import {
  confirmFresh,
  deleteConfirmation,
  describeOutcome,
  planDelete,
  runDelete,
  runUnarchive,
  type BulkAction,
  type BulkHost,
  type BulkOutcome,
} from "./logic/bulk-actions";
import { sessionRowKey } from "../sidebar/logic";
import type { HistorySelection } from "./logic/selection";

export interface BulkPhase {
  action: BulkAction;
  /** `checking` reads what the action will touch; `running` is the native calls. */
  stage: "checking" | "running";
  done: number;
  total: number;
}

/** The hosts as the Core holds them. */
export function coreBulkHost(core: Core): BulkHost {
  return {
    store: (serverId) => core.host(serverId) ?? null,
    label: (serverId) => core.host(serverId)?.name() ?? serverId,
  };
}

export function createHistoryBulk(input: { selectedNodes: () => readonly SessionNode[]; selection: HistorySelection; host: BulkHost }) {
  const phase = signal<BulkPhase | null>(null);
  const reported = signal<{ outcome: BulkOutcome; failedNodes: readonly SessionNode[] } | null>(null);
  let controller: AbortController | null = null;
  let busy = false;
  // Leaving History stops what has not started; a native call already sent finishes.
  effect(() => () => controller?.abort());

  async function execute(action: BulkAction, nodes: readonly SessionNode[], signal: AbortSignal): Promise<BulkOutcome | null> {
    const total = nodes.length;
    const onProgress = ({ done }: { done: number }) => phase.set({ action, stage: "running", done, total });
    const starting = () => phase.set({ action, stage: "running", done: 0, total });
    phase.set({ action, stage: "checking", done: 0, total });
    if (action === "delete") {
      const read = () => planDelete(nodes, input.host, signal);
      const plan = await confirmFresh(
        await read(),
        async (shown, changed) => !signal.aborted && (await confirmDialog(deleteConfirmation(shown, changed))),
        read,
      );
      if (!plan) return null;
      starting();
      return runDelete(plan, input.host, { signal, onProgress });
    }
    starting();
    return runUnarchive(nodes, input.host, { signal, onProgress });
  }

  async function run(action: BulkAction, nodes: readonly SessionNode[] = input.selectedNodes()) {
    if (busy || nodes.length === 0) return;
    busy = true;
    const abort = new AbortController();
    controller = abort;
    reported.set(null);
    const outcome = await execute(action, nodes, abort.signal).catch((error: unknown) => {
      toast.error(error instanceof Error ? error.message : "The action could not start.");
      return null;
    });
    busy = false;
    controller = null;
    phase.set(null);
    if (!outcome) return;
    // What failed stays selected, so Retry and the row menus still reach it. A restored parent of a failed child
    // has left the list, and with it the selection; Retry holds on to it.
    const again = new Set([...outcome.failed.map((entry) => entry.key), ...outcome.partial]);
    input.selection.replace(again);
    if (outcome.failed.length || outcome.stopped || outcome.skipped.length) {
      reported.set({ outcome, failedNodes: nodes.filter((node) => again.has(sessionRowKey(node))) });
    } else toast.show(describeOutcome(outcome), { testID: "history-bulk-toast" });
  }

  return {
    phase: () => phase(),
    report: () => reported()?.outcome ?? null,
    run,
    stop: () => controller?.abort(),
    dismiss: () => reported.set(null),
    retryFailed() {
      const current = reported();
      if (!current) return;
      // The live node when the selection still holds it, the one the run was given otherwise.
      const live = new Map(input.selectedNodes().map((node) => [sessionRowKey(node), node]));
      void run(
        current.outcome.action,
        current.failedNodes.map((node) => live.get(sessionRowKey(node)) ?? node),
      );
    },
  };
}

export type HistoryBulk = ReturnType<typeof createHistoryBulk>;
