// What a History row's press, menu and delete button do, over the Core. Every History row is an
// archived session, so its actions are Restore and Delete. Per-row state lives here keyed by the
// row, because List rows are recycled.
import { signal, type Signal } from "nsh";
import { navigate, setFocusMode } from "../../app";
import { errorMessage, type Core, type SessionNode } from "../../core";
import { confirmDialog, toast } from "../../ui";
import { copySessionId } from "../sidebar/actions";
import { confirmFresh, inspectNativeDelete, restoreBranch, singleDeleteConfirmation } from "./logic/bulk-actions";
import { sessionRowKey } from "../sidebar/logic";
import { coreBulkHost } from "./bulk";

type RowOperation = "restore" | "delete";

const operations = signal<ReadonlyMap<string, RowOperation>>(new Map());
const deleteErrors = signal<ReadonlyMap<string, string>>(new Map());

function setIn<T>(store: { (): ReadonlyMap<string, T>; set(value: ReadonlyMap<string, T>): void }, key: string, value: T | null) {
  const next = new Map(store());
  if (value === null) next.delete(key);
  else next.set(key, value);
  store.set(next);
}

/** What the rows of one mounted History screen share: the screen's leave signal and its one open row menu. */
export interface HistoryRowScope {
  /** Aborted when the screen is left: a row delete that has not reached its confirmation stops (useHistoryDelete aborts on blur). */
  readonly leaving: AbortSignal;
  /** The row whose kebab menu is open: its controls stay shown while the pointer is in the menu. */
  readonly openMenu: Signal<string | null>;
  /** The screen is left. */
  end(): void;
}

/** A screen's scope: it makes one while it is mounted and calls `end` when it unmounts. */
export function createHistoryRowScope(): HistoryRowScope {
  const controller = new AbortController();
  return { leaving: controller.signal, openMenu: signal<string | null>(null), end: () => controller.abort() };
}

export const rowOperation = (node: SessionNode): RowOperation | null => operations().get(sessionRowKey(node)) ?? null;
export const rowDeleteError = (node: SessionNode): string | undefined => deleteErrors().get(sessionRowKey(node));
export const dismissDeleteError = (node: SessionNode) => setIn(deleteErrors, sessionRowKey(node), null);

async function run(node: SessionNode, action: () => Promise<void>) {
  const key = sessionRowKey(node);
  if (operations().has(key)) return;
  setIn(operations, key, "restore");
  try {
    await action();
  } catch (error) {
    toast.error(errorMessage(error) || "Failed to restore session");
  }
  setIn(operations, key, null);
}

export function historyRowActions(core: Core, node: SessionNode, scope: HistoryRowScope) {
  const hostOf = () => {
    const host = core.host(node.serverId);
    if (!host) throw new Error("Host is disconnected.");
    return host;
  };
  const pending = () => rowOperation(node) !== null && rowOperation(node) !== "delete";
  return {
    pending,
    restoring: () => rowOperation(node) === "restore",
    deleting: () => rowOperation(node) === "delete",
    /**
     * An archived session opens read-only (`?archived=1`, buildArchivedSessionRoute), so every row stays
     * pressable.
     */
    open() {
      if (pending()) return;
      setFocusMode(false);
      navigate({ kind: "session", hostId: node.serverId, sessionId: node.session.id, archived: true });
    },
    copyId: () => copySessionId(node.session.id),
    /** Restore brings back the archived children under the row, as History's bulk Unarchive does. */
    restore: () =>
      void run(node, async () => {
        const host = hostOf();
        const failures = new Map<string, unknown>();
        await restoreBranch(coreBulkHost(core), node, new Set(), failures);
        const first = failures.values().next();
        if (!first.done) throw first.value;
        await host.sync().catch(() => {});
      }),
    /** Delete with its native descendants, after a confirmation that counts them. */
    async remove() {
      const key = sessionRowKey(node);
      if (operations().has(key)) return;
      setIn(operations, key, "delete");
      setIn(deleteErrors, key, null);
      const signal = scope.leaving;
      try {
        const host = core.host(node.serverId);
        if (!host || !host.connected()) throw new Error("Host is disconnected");
        const confirmed = await confirmFresh(
          await inspectNativeDelete(host, node.session.id, signal),
          // History was left while the host answered: no confirmation opens over whatever the user went to.
          async (counts, changed) => !signal.aborted && (await confirmDialog(singleDeleteConfirmation(node, counts, changed))),
          // Confirmed: leaving History no longer stops the delete.
          () => inspectNativeDelete(host, node.session.id),
        );
        if (confirmed) {
          await host.deleteSession(node.session.id);
          await host.sync().catch(() => {});
        }
      } catch (error) {
        if (!signal.aborted) setIn(deleteErrors, key, error instanceof Error ? error.message : "Could not delete the session");
      }
      setIn(operations, key, null);
    },
  };
}

export type HistoryRowActions = ReturnType<typeof historyRowActions>;