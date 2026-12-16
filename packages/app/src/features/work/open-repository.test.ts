// The Repository row's seam focuses the fixed Git tab on the pressed checkout and handles the press, so
// the branch pull request URL is only the fallback for a row the tab cannot open.
//   nsh test src/features/work/open-repository.test.ts
import { expect, test } from "nsh/test";
import { GIT_TAB_ID, sidePanel, type SidePanelScope } from "../../app";
import { gitSelection } from "../git/state";
import { openCheckout } from "./actions";
import { openRepository } from "./open-repository";

const path = "/Users/demo/code/rendair/rendair-next-v1";

function scopeOf(sessionId: string): SidePanelScope {
  return { hostId: "local", folder: "/Users/demo/code/rendair", sessionId };
}

test("the seam focuses the fixed Git tab on the checkout and says it handled the open", () => {
  const scope = scopeOf("ses_seam_a");
  expect(sidePanel(scope).tabs).toEqual([]);
  expect(openRepository(scope, path)).toBe(true);
  expect(sidePanel(scope).tabs).toEqual([]);
  expect(sidePanel(scope).activeTabId).toBe(GIT_TAB_ID);
  expect(gitSelection(scope)?.repoRoot).toBe(path);
});

test("a Repository row focuses the Git tab and never the pull request URL", () => {
  const scope = scopeOf("ses_seam_b");
  const pr = { ref: "rendair/rendair#681", number: 681, state: "open" as const, url: "https://github.com/rendair/rendair/pull/681" };
  const opened: (string | null | undefined)[] = [];
  openCheckout(scope, { path, pr }, { seam: openRepository, url: (url) => opened.push(url) });
  expect(opened).toEqual([]);
  expect(sidePanel(scope).tabs).toEqual([]);
  expect(sidePanel(scope).activeTabId).toBe(GIT_TAB_ID);
  expect(gitSelection(scope)?.repoRoot).toBe(path);
});
