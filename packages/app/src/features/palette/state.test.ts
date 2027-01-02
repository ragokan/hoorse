// The rows the palette's sources contribute (state.ts).
//   nsh test src/features/palette/state.test.ts
import { effect, signal } from "nsh";
import { expect, test } from "nsh/test";
import type { CommandCenterContribution } from "./logic/contributions";
import { closeCommandCenter, commandCenterContributions, openCommandCenter, useCommandCenterActions } from "./state";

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

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const titles = () => commandCenterContributions().contributions.map((row) => row.id.split(":")[1]);

test("a closed palette follows no source; it opens with the rows as they are now", async () => {
  const title = signal("First");
  let reads = 0;
  const actions = () => {
    reads += 1;
    return [action(title())];
  };
  effect(() => useCommandCenterActions({ sourceId: "followed", enabled: () => true, actions }));
  title.set("Second");
  await tick();
  expect(reads).toBe(0);
  openCommandCenter();
  expect(titles()).toEqual(["Second"]);
  title.set("Third");
  await tick();
  expect(titles()).toEqual(["Third"]);
  closeCommandCenter();
  const before = reads;
  title.set("Fourth");
  await tick();
  expect(reads).toBe(before);
  // Its rows stay for the closing animation, and it opens again with the current ones.
  expect(titles()).toEqual(["Third"]);
  openCommandCenter();
  expect(titles()).toEqual(["Fourth"]);
  closeCommandCenter();
});

test("the registrations of one run reach a reader once, after the run", async () => {
  openCommandCenter();
  const seen: number[] = [];
  effect(() => void seen.push(commandCenterContributions().contributions.length));
  // Three sources register in one run, as three components mounting together do.
  effect(() => {
    for (const sourceId of ["one", "two", "three"]) {
      useCommandCenterActions({ sourceId, enabled: () => true, actions: () => [action("a")] });
    }
  });
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  expect(seen.at(-1)! - seen[0]!).toBe(3);
  expect(seen).toHaveLength(2);
  closeCommandCenter();
});

const find = (id: string) => commandCenterContributions().contributions.find((row) => row.id === id);

test("a rebuilt equivalent list keeps its rows and tells no one; a row runs the newest callback", async () => {
  const build = signal(1);
  const title = signal("New session");
  const ran: number[] = [];
  const actions = (): CommandCenterContribution[] => {
    const made = build();
    return [{ ...action("new"), presentation: { kind: "action", title: title() }, run: () => void ran.push(made) }];
  };
  effect(() => useCommandCenterActions({ sourceId: "kept", enabled: () => true, actions }));
  openCommandCenter();
  await tick();
  const listed = find("kept:new")!;
  let notified = 0;
  effect(() => {
    commandCenterContributions();
    notified += 1;
  });
  build.set(2);
  await tick();
  expect(find("kept:new")).toBe(listed);
  expect(notified).toBe(1);
  void listed.run();
  expect(ran).toEqual([2]);
  title.set("Start session");
  await tick();
  expect(find("kept:new")).not.toBe(listed);
  expect(notified).toBe(2);
  closeCommandCenter();
});

test("a source still resolving keeps the list loading until it is listed", async () => {
  const ready = signal(false);
  effect(() => useCommandCenterActions({ sourceId: "folder", enabled: ready, loading: () => !ready(), actions: () => [action("copy")] }));
  openCommandCenter();
  await tick();
  expect(commandCenterContributions().loading).toBe(true);
  expect(find("folder:copy")).toBeUndefined();
  ready.set(true);
  await tick();
  expect(commandCenterContributions().loading).toBe(false);
  expect(find("folder:copy")).toBeDefined();
  closeCommandCenter();
});

test("under one sourceId the newest source is listed, and the older one leaving takes nothing with it", async () => {
  const olderMounted = signal(true);
  const source = (id: string) => useCommandCenterActions({ sourceId: "pane", enabled: () => true, actions: () => [action(id)] });
  openCommandCenter();
  effect(() => {
    if (olderMounted()) source("older");
  });
  effect(() => source("newer"));
  await tick();
  expect(find("pane:older")).toBeUndefined();
  olderMounted.set(false);
  await tick();
  expect(find("pane:newer")).toBeDefined();
  closeCommandCenter();
});
