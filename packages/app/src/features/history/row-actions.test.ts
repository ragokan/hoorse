// A History row's Delete: the host walk that counts what it takes stops when History is left, so no confirmation
// opens over wherever the user went (useHistoryDelete aborts on blur). Each mounted History screen has its own
// scope: another screen being left or mounted changes nothing here.
//   nsh test src/features/history/row-actions.test.ts
import { expect, test } from "nsh/test";
import type { Core, SessionInfo, SessionNode } from "../../core";
import { createHistoryRowScope, historyRowActions, rowDeleteError, rowOperation } from "./row-actions";

const info = {
  id: "ses_row_delete",
  projectID: "prj_test",
  cost: 0,
  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  time: { created: 1, updated: 1 },
  location: { directory: "/work/app" },
} as unknown as SessionInfo;
const node = { serverId: "local", session: { ...info, title: "Row" }, children: [] } as unknown as SessionNode;

function gatedCore() {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const deleted: string[] = [];
  const host = {
    connected: () => true,
    api: {
      getSession: async () => info,
      listSessions: async () => {
        await gate;
        return { data: [], cursor: { next: null } };
      },
      activeSessions: async () => ({}),
    },
    deleteSession: async (id: string) => void deleted.push(id),
  };
  return { core: { host: () => host } as unknown as Core, release, deleted };
}

test("a row Delete whose host walk is still out when History is left ends without a confirmation or an error", async () => {
  const { core, release, deleted } = gatedCore();
  const scope = createHistoryRowScope();
  const removing = historyRowActions(core, node, scope).remove();
  expect(rowOperation(node)).toBe("delete");
  // The user leaves History while the host is still counting what the delete takes.
  scope.end();
  release();
  await removing;
  // Nothing waits on a dialog: the operation is over, and nothing was deleted or reported.
  expect(rowOperation(node)).toBeNull();
  expect(rowDeleteError(node)).toBeUndefined();
  expect(deleted).toEqual([]);
});

test("each History screen has its own open row menu", () => {
  const first = createHistoryRowScope();
  const second = createHistoryRowScope();
  first.openMenu.set("local:ses_row_delete");
  expect(first.openMenu()).toBe("local:ses_row_delete");
  expect(second.openMenu()).toBeNull();
  first.end();
  second.end();
});
