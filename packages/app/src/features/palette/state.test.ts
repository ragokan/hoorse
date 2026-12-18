// The contribution registry's bridge to the palette's signal (state.ts).
//   nsh test src/features/palette/state.test.ts
import { effect } from "nsh";
import { expect, test } from "nsh/test";
import type { CommandCenterContribution } from "./logic/contributions";
import { commandCenterContributions, useCommandCenterActions } from "./state";

function action(id: string): CommandCenterContribution {
  return {
    id,
    group: "actions",
    groupRank: 0,
    rank: 0,
    keywords: [],
    visibility: "always",
    run: () => {},
    presentation: { kind: "action", title: id, icon: { name: "plus", strokeWidth: 2.4 } },
  };
}

test("the registrations of one run reach a reader once, after the run", async () => {
  const seen: number[] = [];
  effect(() => void seen.push(commandCenterContributions().contributions.length));
  // Three sources register in one run, as three components mounting together do.
  effect(() => {
    for (const sourceId of ["one", "two", "three"]) {
      useCommandCenterActions({ sourceId, enabled: () => true, actions: () => [action("a")] });
    }
  });
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  expect(seen).toEqual([0, 3]);
});
