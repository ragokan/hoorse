// The action registry's dispatch of an id registered more than once: the highest-priority registration that applies
// runs (newest among equals), and `action(id)` reads that same one, so a menu or a palette row shows what runs.
//   nsh test src/app/actions/registry.test.tsx
import { signal } from "nsh";
import { expect, test } from "nsh/test";
import { action, actions, registerAction, runAction } from "./registry";

const ID = "test.registry.multi";

function ran() {
  const log: string[] = [];
  return { log, run: (name: string) => () => void log.push(name) };
}

test("the newest registration of equal priority runs, and action() reads it", () => {
  const { log, run } = ran();
  const offs = [registerAction({ id: ID, title: "Old", run: run("old") }), registerAction({ id: ID, title: "New", run: run("new") })];
  expect(action(ID)?.title).toBe("New");
  expect(runAction(ID)).toBe(true);
  expect(log).toEqual(["new"]);
  offs.forEach((off) => off());
  expect(action(ID)).toBeUndefined();
});

test("a disabled newest registration falls through to an older enabled one, in run, action() and actions", () => {
  const { log, run } = ran();
  const blocked = signal<string | null>("Not now");
  const offs = [
    registerAction({ id: ID, title: "Old", run: run("old") }),
    registerAction({ id: ID, title: "New", reason: blocked, run: run("new") }),
  ];
  // What runs is what is shown.
  expect(runAction(ID)).toBe(true);
  expect(log).toEqual(["old"]);
  expect(action(ID)?.title).toBe("Old");
  expect(actions().find((entry) => entry.id === ID)?.title).toBe("Old");
  // Once the newest applies it stands for the id again.
  blocked.set(null);
  expect(action(ID)?.title).toBe("New");
  expect(actions().find((entry) => entry.id === ID)?.title).toBe("New");
  offs.forEach((off) => off());
});

test("a higher priority wins over a newer registration, and its being off hands over to the lower one", () => {
  const { log, run } = ran();
  const applies = signal(true);
  const offs = [
    registerAction({ id: ID, title: "Panel", priority: 200, when: () => applies(), run: run("panel") }),
    registerAction({ id: ID, title: "Main", priority: 100, run: run("main") }),
  ];
  expect(action(ID)?.title).toBe("Panel");
  runAction(ID);
  applies.set(false);
  expect(action(ID)?.title).toBe("Main");
  runAction(ID);
  expect(log).toEqual(["panel", "main"]);
  offs.forEach((off) => off());
});

test("with every registration off, action() is the newest so its reason can be shown, and nothing runs", () => {
  const { log, run } = ran();
  const offs = [
    registerAction({ id: ID, title: "Old", reason: () => "Old reason", run: run("old") }),
    registerAction({ id: ID, title: "New", reason: () => "New reason", run: run("new") }),
  ];
  expect(runAction(ID)).toBe(false);
  expect(log).toEqual([]);
  expect(action(ID)?.title).toBe("New");
  expect(action(ID)?.reason()).toBe("New reason");
  expect(action(ID)?.enabled()).toBe(false);
  offs.forEach((off) => off());
});
