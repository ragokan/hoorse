// The selected-session actions' `when`s (actions.ts registerSidebarActions): Archive, Mark as done, Rename and Pin each need the
// selected row, which is a walk of every row in the sidebar tree, so they share one walk per selection or tree change.
//   nsh test src/features/sidebar/actions.test.ts
import { effect, signal } from "nsh";
import { expect, test } from "nsh/test";
import { action } from "../../app";
import type { SessionNode } from "../../core";
import type { SidebarState } from "./state";
import { registerSidebarActions } from "./actions";

function node(id: string): SessionNode {
  return {
    serverId: "local",
    session: { id, projectID: "p", title: id, time: { created: 0, updated: 0 }, location: { directory: "/d" } } as SessionNode["session"],
    children: [],
  };
}

test("the selected-session actions share one walk of the tree per selection change", () => {
  const nodes = Array.from({ length: 40 }, (_, i) => node(`s${i}`));
  const selection = signal<{ serverId: string; sessionID: string } | null>({ serverId: "local", sessionID: "s7" });
  let walks = 0;
  const state = {
    selection: () => selection(),
    model: {
      tree: () => {
        walks++;
        return nodes;
      },
      canMarkDone: () => true,
    },
    // Archive and Rename wait for a connected host (actions.ts `selectedOnline`); Pin needs pins support, which this host lacks.
    host: () => ({ connected: () => true, pinsSupported: () => false }),
    operation: () => null,
  } as unknown as SidebarState;
  const off = registerSidebarActions(state);
  const answers: boolean[] = [];
  // The readers the shell has: each action's `enabled` asked by several bindings.
  effect(() => {
    for (let reader = 0; reader < 6; reader++) {
      // The actions are gone after `off()`, which runs the effect once more.
      answers.push(action("session.archive")?.enabled() ?? false, action("session.rename")?.enabled() ?? false);
    }
  });
  expect(answers.every(Boolean)).toBe(true);
  expect(walks).toBe(1);
  selection.set({ serverId: "local", sessionID: "s30" });
  expect(answers.length).toBe(24);
  expect(walks).toBe(2);
  selection.set(null);
  // No selection has no row to find: no walk.
  expect(answers.slice(-12).some(Boolean)).toBe(false);
  expect(walks).toBe(2);
  off();
});