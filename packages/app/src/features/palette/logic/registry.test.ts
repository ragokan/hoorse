// Unit tests of the contribution registry (logic/registry.ts).
//   nsh test src/features/palette/logic/registry.test.ts
import { expect, test } from "nsh/test";
import type { CommandCenterContribution } from "./contributions";
import { createCommandCenterRegistry } from "./registry";

function action(id: string, title: string, run: () => void = () => {}): CommandCenterContribution {
  return {
    id,
    group: "actions",
    groupRank: 0,
    rank: 0,
    keywords: [],
    visibility: "always",
    run,
    presentation: { kind: "action", title, icon: { name: "plus", strokeWidth: 2.4 } },
  };
}

test("an equivalent registration keeps the listed object and notifies no one; its run is the latest", () => {
  const registry = createCommandCenterRegistry();
  const owner = { sourceId: "root", token: Symbol("root") };
  let notified = 0;
  registry.subscribe(() => notified++);
  const ran: string[] = [];
  registry.replace({ owner, contributions: [action("new", "New session", () => ran.push("first"))] });
  const listed = registry.getSnapshot().contributions[0]!;
  expect(listed.id).toBe("root:new");
  expect(notified).toBe(1);
  // Rebuilt with a new callback only: the same listed row, no notification, the new callback runs.
  registry.replace({ owner, contributions: [action("new", "New session", () => ran.push("second"))] });
  expect(registry.getSnapshot().contributions[0]).toBe(listed);
  expect(notified).toBe(1);
  void listed.run();
  expect(ran).toEqual(["second"]);
  // A changed title is a changed row.
  registry.replace({ owner, contributions: [action("new", "Start session")] });
  expect(registry.getSnapshot().contributions[0]).not.toBe(listed);
  expect(notified).toBe(2);
});

test("loading: a source still resolving keeps the snapshot loading, listed or not", () => {
  const registry = createCommandCenterRegistry();
  const owner = { sourceId: "folder", token: Symbol("folder") };
  expect(registry.getSnapshot().loading).toBe(false);
  registry.replace({ owner, contributions: [], loading: true });
  expect(registry.getSnapshot()).toMatchObject({ contributions: [], loading: true });
  registry.replace({ owner, contributions: [action("copy", "Copy folder path")], loading: false });
  expect(registry.getSnapshot().loading).toBe(false);
  expect(registry.getSnapshot().contributions.map((item) => item.id)).toEqual(["folder:copy"]);
  registry.remove(owner);
  expect(registry.getSnapshot()).toMatchObject({ contributions: [], loading: false });
});