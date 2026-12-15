// Leaving a removed host on the compact Settings stack (navigation/settings-navigation.test.ts):
// planReturnAfterHostRemoval's plans (src/app/navigation/stack.test.ts covers the pops themselves).
//   nsh test src/features/settings/dev/host-removal.test.ts
import { expect, test } from "nsh/test";
import type { Route } from "../../../app";
import { planReturnAfterHostRemoval } from "../frame";

const ROOT: Route = { kind: "settings", page: "" };
const SAVED_HOSTS: Route = { kind: "settings", page: "hosts" };
const DEVICE_PAGE: Route = { kind: "settings", page: "hosts", hostId: "gone" };
const OVERVIEW: Route = { kind: "settings", page: "host", hostId: "gone" };
const OTHER_HOST: Route = { kind: "settings", page: "models", hostId: "kept" };

test("removing a host reached through its Overview pops every entry for that host, then opens Saved hosts", () => {
  expect(planReturnAfterHostRemoval([ROOT, OTHER_HOST, OVERVIEW, DEVICE_PAGE], "gone")).toEqual({ kind: "pop", count: 2, pushSavedHosts: true });
});

test("returns to an open Saved hosts instead of opening a second one", () => {
  expect(planReturnAfterHostRemoval([ROOT, SAVED_HOSTS, DEVICE_PAGE], "gone")).toEqual({ kind: "pop", count: 1, pushSavedHosts: false });
});

test("replaces a stack the removed host's pages started", () => {
  expect(planReturnAfterHostRemoval([DEVICE_PAGE], "gone")).toEqual({ kind: "replaceStack" });
  expect(planReturnAfterHostRemoval([OVERVIEW, DEVICE_PAGE], "gone")).toEqual({ kind: "replaceStack" });
});

test("leaves the user's page alone when Back moved them on before the removal finished", () => {
  expect(planReturnAfterHostRemoval([ROOT], "gone", false)).toEqual({ kind: "pop", count: 0, pushSavedHosts: false });
  expect(planReturnAfterHostRemoval([ROOT, OTHER_HOST, OVERVIEW], "gone", false)).toEqual({ kind: "pop", count: 1, pushSavedHosts: false });
});
