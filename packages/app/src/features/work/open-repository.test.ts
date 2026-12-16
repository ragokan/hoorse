// The Repository row's seam opens the Changes tab on the pressed checkout and handles the press, so the
// branch pull request URL is only the fallback for a row the tab cannot open.
//   nsh test src/features/work/open-repository.test.ts
import { expect, test } from "nsh/test";
import { sidePanel, type SidePanelScope } from "../../app";
import { openCheckout } from "./actions";
import { openRepository } from "./open-repository";

const path = "/Users/demo/code/rendair/rendair-next-v1";

function scopeOf(sessionId: string): SidePanelScope {
  return { hostId: "local", folder: "/Users/demo/code/rendair", sessionId };
}

test("the seam opens the Changes tab on the checkout and says it handled the open", () => {
  const scope = scopeOf("ses_seam_a");
  expect(sidePanel(scope).tabs).toEqual([]);
  expect(openRepository(scope, path)).toBe(true);
  const { tabs, activeTabId } = sidePanel(scope);
  expect(tabs.map((tab) => tab.target)).toEqual([{ kind: "changes", repoRoot: path }]);
  expect(activeTabId).toBe(tabs[0]?.id);
});

test("a Repository row opens the Changes tab and never the pull request URL", () => {
  const scope = scopeOf("ses_seam_b");
  const pr = { ref: "rendair/rendair#681", number: 681, state: "open" as const, url: "https://github.com/rendair/rendair/pull/681" };
  const opened: (string | null | undefined)[] = [];
  openCheckout(scope, { path, pr }, { seam: openRepository, url: (url) => opened.push(url) });
  expect(opened).toEqual([]);
  expect(sidePanel(scope).tabs.map((tab) => tab.target)).toEqual([{ kind: "changes", repoRoot: path }]);
});
