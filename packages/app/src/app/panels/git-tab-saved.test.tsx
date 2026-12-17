// Saved panels from before Git was a fixed tab (an old closable `changes` tab, maybe selected)
// migrate to the fixed Git tab: no duplicate Git tab, and a saved active Git tab stays selected.
//   nsh test src/app/panels/git-tab-saved.test.tsx
import { expect, open, test } from "nsh/test";

const KEY = "@hoorse:app/side-panel";
const SESSION_KEY = "local\u0000/work/a\u0000ses_s";

const oldChanges = { id: "tab_old_changes", target: { kind: "changes", repoRoot: "/work/a" } };
const fileTab = { id: "tab_file", target: { kind: "file", path: "src/a.ts" } };

async function restore(activeTabId: string, tabs: unknown[]): Promise<{ read: string; app: Awaited<ReturnType<typeof open>> }> {
  const app = await open("./dev/saved-git-app.tsx", {
    platform: "macos",
    width: 800,
    height: 400,
    storage: {
      [KEY]: JSON.stringify({ version: 1, width: 412, panels: { [SESSION_KEY]: { tabs, activeTabId, previewTabId: null, open: true } } }),
    },
  });
  await app.waitFor("id:saved-git-read");
  await app.waitUntil(() => !app.texts().some((text) => text === "loading"));
  return { app, read: app.texts().find((text) => text.includes("|")) ?? "" };
}

test("an old saved closable Git (changes) tab becomes the fixed Git tab without a duplicate", async () => {
  const { app, read } = await restore("tab_old_changes", [oldChanges, fileTab]);
  expect(read).toBe(`git|tab_file|files,git,tab_file`);
  // The next save writes the migrated panel: the old closable tab is gone and Git is the fixed active tab.
  await app.waitUntil(() => {
    const saved = JSON.parse(app.storage()[KEY] ?? "{}") as { panels?: Record<string, { tabs?: { id: string }[]; activeTabId?: string }> };
    return saved.panels?.[SESSION_KEY]?.activeTabId === "git";
  });
  const saved = JSON.parse(app.storage()[KEY]!) as { panels: Record<string, { tabs: { id: string; target: { kind: string } }[]; activeTabId: string }> };
  expect(saved.panels[SESSION_KEY]!.tabs.map((tab) => tab.id)).toEqual(["tab_file"]);
  expect(saved.panels[SESSION_KEY]!.tabs.some((tab) => tab.target.kind === "changes")).toBe(false);
  expect(saved.panels[SESSION_KEY]!.activeTabId).toBe("git");
  app.dispose();
});

test("a saved panel with only the old Git tab migrates to the active fixed Git tab", async () => {
  const { app, read } = await restore("tab_old_changes", [oldChanges]);
  expect(read).toBe(`git|-|files,git`);
  app.dispose();
});

test("a saved active Git tab stays selected when Work visibility is known", async () => {
  // A saved panel naming the fixed Git id directly (a build after this change) is not reset to Files by Work's visibility.
  const { app, read } = await restore("git", []);
  expect(read).toBe(`git|-|files,git`);
  app.dispose();
});
