// The sidebar callout registry (contexts/sidebar-callout-state.test.ts): priority and order, replacing by
// id, removers that remove only their own showing, `nativeOnly`, and dismissals that persist.
//   nsh test src/app/layout/sidebar-callouts.test.ts
import { Storage } from "nsh";
import { expect, test } from "nsh/test";
import { STORAGE_KEYS } from "../storage";
import {
  activeSidebarCallout,
  dismissSidebarCallout,
  resetSidebarCallouts,
  showSidebarCallout,
} from "./sidebar-callouts";

const idOf = (options?: { nativeOnly?: boolean }) => activeSidebarCallout(options)?.id ?? null;

test("the highest priority shows, the earliest shown among equals", () => {
  resetSidebarCallouts();
  showSidebarCallout({ id: "a", title: "A" });
  showSidebarCallout({ id: "b", title: "B" });
  expect(idOf()).toBe("a");
  const removeC = showSidebarCallout({ id: "c", title: "C", priority: 2 });
  expect(idOf()).toBe("c");
  removeC();
  expect(idOf()).toBe("a");
});

test("showing an id again replaces it in place; an older remover leaves the newer showing", () => {
  resetSidebarCallouts();
  const first = showSidebarCallout({ id: "a", title: "A1" });
  showSidebarCallout({ id: "b", title: "B" });
  showSidebarCallout({ id: "a", title: "A2" });
  expect(activeSidebarCallout()?.title).toBe("A2");
  first();
  expect(activeSidebarCallout()?.title).toBe("A2");
});

test("nativeOnly keeps the callouts marked native", () => {
  resetSidebarCallouts();
  showSidebarCallout({ id: "desktop", title: "Desktop app", priority: 5 });
  showSidebarCallout({ id: "host", title: "Host", native: true });
  expect(idOf()).toBe("desktop");
  expect(idOf({ nativeOnly: true })).toBe("host");
});

test("a dismissal key waits for the stored dismissals, and a dismissal persists", async () => {
  await Storage.setItem(STORAGE_KEYS.sidebarCalloutDismissals, JSON.stringify(["old"]));
  resetSidebarCallouts();
  let dismissed = 0;
  showSidebarCallout({ id: "old", title: "Old", dismissalKey: "old" });
  showSidebarCallout({ id: "new", title: "New", dismissalKey: " new ", onDismiss: () => dismissed++ });
  expect(idOf()).toBe(null);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(idOf()).toBe("new");
  dismissSidebarCallout("new");
  expect(dismissed).toBe(1);
  expect(idOf()).toBe(null);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(JSON.parse((await Storage.getItem(STORAGE_KEYS.sidebarCalloutDismissals)) ?? "[]")).toEqual(["old", "new"]);
  // Shown again after a relaunch, it stays dismissed.
  resetSidebarCallouts();
  showSidebarCallout({ id: "new", title: "New", dismissalKey: "new" });
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(idOf()).toBe(null);
});