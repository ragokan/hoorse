// The route's side panel scope (active.ts activeSidePanelScope): every action's `when`, the panels and the composer ask it,
// and each answer is a session lookup through the Core, so it is answered once per route change and keeps its object.
//   nsh test src/app/panels/active.test.ts
import { effect } from "nsh";
import { expect, test } from "nsh/test";
import { navigate } from "../navigation/router";
import { activeSidePanelScope, registerSidePanelScopeResolver } from "./active";

test("the active scope is answered once per route change, to every reader, and keeps its object", () => {
  let lookups = 0;
  const off = registerSidePanelScopeResolver((route) => {
    if (route.kind !== "session") return null;
    lookups++;
    return { hostId: route.hostId, folder: "/work/app", sessionId: route.sessionId };
  });
  // A reader as the shell has them: an effect that asks several times (action `when`s, the composer, the panels).
  const seen: unknown[] = [];
  effect(() => {
    for (let reader = 0; reader < 8; reader++) seen.push(activeSidePanelScope());
  });
  navigate({ kind: "session", hostId: "local", sessionId: "ses_a" });
  const before = lookups;
  const first = activeSidePanelScope();
  for (let reader = 0; reader < 8; reader++) expect(activeSidePanelScope()).toBe(first);
  expect(lookups).toBe(before);
  expect(first).toEqual({ hostId: "local", folder: "/work/app", sessionId: "ses_a" });
  // Another session is another scope, answered once for all its readers.
  navigate({ kind: "session", hostId: "local", sessionId: "ses_b" });
  const second = activeSidePanelScope();
  for (let reader = 0; reader < 8; reader++) expect(activeSidePanelScope()).toBe(second);
  expect(second).not.toBe(first);
  expect(lookups - before).toBe(1);
  off();
});