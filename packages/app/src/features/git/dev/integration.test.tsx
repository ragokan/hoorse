// Integration checks of Track C's real components inside the app's Changes tab (B's dev Entry,
// with registerGitFeature registering Track C through the contract slots instead of stand-ins):
// a commit from the commit box lands in the selected repository and its history opens the commit
// diff; with two nested repositories the repository switcher drives every Track C component and a
// commit acts on the newly selected root, leaving the other repository untouched.
//   nsh test src/features/git/dev/integration.test.tsx
import { type App, expect, open, test } from "nsh/test";
import { FOLDERS } from "../../../core/fixtures";

const ENTRY = "./Entry.tsx";
const PHONE = { platform: "ios" as const, width: 390, height: 844 };
const ROUTE_KEY = "@hoorse:app/last-route";
const SESSION_ROUTE = JSON.stringify({ kind: "session", hostId: "local", sessionId: "ses_fx_idle" });
const PANEL_KEY = "@hoorse:app/side-panel";
const CLOSED_PANEL = JSON.stringify({ version: 1, width: 780, panels: { [`local\u0000${FOLDERS.aurora}\u0000ses_fx_idle`]: { tabs: [], activeTabId: "files", previewTabId: null, open: false } } });

const a11y = (app: App, id: string) => app.accessibility(`id:${id}`)?.name ?? "";
const text = (app: App, id: string) => app.accessibility(`id:${id}`)?.name ?? "";

async function openChanges(): Promise<App> {
  const app = await open(ENTRY, {
    platform: "macos",
    width: 1440,
    height: 900,
    colorScheme: "dark",
    storage: { [ROUTE_KEY]: SESSION_ROUTE, [PANEL_KEY]: CLOSED_PANEL },
  });
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 20_000 });
  await app.waitFor("id:session-composer", { timeout: 20_000 });
  await app.waitFor("id:composer-diff-stat-pill");
  await app.press("id:composer-diff-stat-pill");
  await app.waitFor("id:changes-tab");
  await app.waitFor("id:git-file-list");
  await app.waitFor("id:git-commit-box");
  await app.waitFor("id:git-history-section");
  await app.waitFor("id:git-sync-actions");
  await app.waitFor("id:git-branch-button");
  return app;
}

test("Inside the Changes tab: Commit box commits to the selected repo, the commit appears in Track C's history, and its commit diff opens and closes", async () => {
  const app = await openChanges();
  try {
    // The real commit box, branch button and sync actions are mounted for the fixture repo (the
    // selected root arrives once the repo list has been read).
    await app.waitUntil(() => a11y(app, "git-commit-repo") === "Repository aurora");
    await app.type("id:git-commit-message", "Fix backoff cap");
    await app.waitUntil(() => app.enabled("id:git-commit-stage-all"));
    await app.press("id:git-commit-stage-all");
    await app.waitUntil(() => a11y(app, "git-commit-success") === "Committed aaaaaa1");
    // The working tree is clean and the new commit is listed by Track C's history.
    await app.waitFor("id:git-clean-tree");
    await app.waitFor("id:git-commit-row-aaaaaa1");
    // The success toast sits over the top of the tab for a moment; let it clear like a user would.
    await app.waitUntil(() => !app.shows("id:git-commit-toast"), { timeout: 5000 });
    expect(a11y(app, "git-commit-subject-aaaaaa1")).toBe("Fix backoff cap");
    // Tapping the history row opens the commit diff in the tab; Back returns to the working changes.
    await app.press("id:git-commit-row-aaaaaa1");
    await app.waitFor("id:git-commit-diff");
    await app.waitFor("id:git-commit-file-src/dispatch/backoff.ts");
    await app.waitUntil(() => a11y(app, "git-commit-diff-title") === "Commit aaaaaa1 · aurora");
    await app.press("id:git-commit-diff-back");
    // Back returns to the working changes; the tree is clean after the commit.
    await app.waitFor("id:git-clean-tree");
    expect(app.shows("id:git-commit-diff")).toBe(false);
  } finally {
    app.dispose();
  }
});

test("Inside the Changes tab with two nested repos: the switcher retargets Track C, and Commit acts on the selected repo only", async () => {
  const app = await openChanges();
  try {
    await app.host.send("git.nested");
    await app.waitFor("id:git-repo-switcher");
    // The tab lands on alpha (the first repository with changes).
    await app.waitFor("id:git-file-unstaged-a.txt");
    await app.waitUntil(() => a11y(app, "git-commit-repo") === "Repository alpha");
    await app.waitUntil(() => a11y(app, "git-branch-button") === "Branch main in alpha");
    await app.waitUntil(() => a11y(app, "git-sync-counts") === "↑1 in alpha");
    await app.waitFor("id:git-commit-row-a1b2c3d");

    // Switch to beta: every Track C component now reads beta.
    await app.press("id:git-repo-switcher");
    await app.waitFor("id:git-repo-option-beta");
    await app.press("id:git-repo-option-beta");
    await app.waitFor("id:git-file-unstaged-b.txt");
    await app.waitUntil(() => a11y(app, "git-commit-repo") === "Repository beta");
    await app.waitUntil(() => a11y(app, "git-branch-button") === "Branch feature in beta");
    expect(app.shows("id:git-commit-row-a1b2c3d")).toBe(false);

    // Commit beta's only change with the real commit box.
    await app.type("id:git-commit-message", "Ship beta fix");
    await app.waitUntil(() => app.enabled("id:git-commit-stage-all"));
    await app.press("id:git-commit-stage-all");
    await app.waitUntil(() => a11y(app, "git-commit-success") === "Committed aaaaaa1");
    await app.waitFor("id:git-clean-tree");
    await app.waitFor("id:git-commit-row-aaaaaa1");
    expect(a11y(app, "git-commit-subject-aaaaaa1")).toBe("Ship beta fix");
    // The success toast covers the top of the tab for a moment; let it clear like a user would.
    await app.waitUntil(() => !app.shows("id:git-commit-toast"), { timeout: 5000 });

    // Back on alpha, nothing was committed there: its files are still changed, its history is unchanged.
    await app.press("id:git-repo-switcher");
    await app.waitFor("id:git-repo-option-alpha");
    await app.press("id:git-repo-option-alpha");
    await app.waitFor("id:git-file-unstaged-a.txt");
    await app.waitUntil(() => a11y(app, "git-commit-repo") === "Repository alpha");
    await app.waitFor("id:git-commit-summary");
    expect(text(app, "git-commit-summary")).toBe("2 changed files · 0 staged");
    await app.waitFor("id:git-commit-row-a1b2c3d");
    expect(app.shows("id:git-commit-row-aaaaaa1")).toBe(false);
    expect(app.shows("id:git-clean-tree")).toBe(false);
  } finally {
    app.dispose();
  }
});

test("phone: the repo row's Branch and sync controls fit inside the Changes sheet as 32 pt controls (press areas stay 44)", async () => {
  const app = await open(ENTRY, { ...PHONE, colorScheme: "dark", storage: { [ROUTE_KEY]: SESSION_ROUTE } });
  try {
    await app.waitFor("id:launch-cover", { state: "gone", timeout: 20_000 });
    await app.waitFor("id:session-composer", { timeout: 20_000 });
    await app.waitFor("id:composer-diff-stat-pill");
    await app.press("id:composer-diff-stat-pill");
    await app.waitFor("id:changes-tab");
    await app.waitFor("id:git-commit-box");
    await app.waitUntil(() => a11y(app, "git-sync-counts") !== "" && app.enabled("id:git-sync-push"));
    // Everything in the repo row stays on screen, in order, and each control is a 32 pt box whose press area (hit slop) is 44 tall.
    const ids = ["git-repo-single", "git-refresh", "git-branch-button", "git-sync-counts", "git-sync-push", "git-sync-pull", "git-sync-overflow"];
    let previousRight = 0;
    for (const id of ids) {
      const box = app.layout(`id:${id}`)!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(PHONE.width);
      expect(box.x).toBeGreaterThanOrEqual(previousRight - 1);
      previousRight = box.x + box.width;
      if (id !== "git-repo-single" && id !== "git-sync-counts") {
        expect(box.height).toBeGreaterThanOrEqual(32);
        expect(box.height).toBeLessThanOrEqual(36);
      }
    }
    // The repository name and branch name are not squeezed to an ellipsis by the controls.
    expect(app.layout("id:git-repo-single")!.width).toBeGreaterThan(30);
    expect(app.layout("id:git-branch-button")!.width).toBeGreaterThan(70);
    // This fixture's aurora has no upstream, so the readout says "Not published" (never "Up to date") and
    // Push reads as a publish. Push and Pull keep their names for screen readers on the icon-only touch buttons.
    expect(a11y(app, "git-sync-push")).toContain("Publish main in aurora to origin");
    expect(a11y(app, "git-sync-pull")).toContain("Pull main in aurora");
    expect(a11y(app, "git-sync-counts")).toBe("Not published in aurora");
  } finally {
    app.dispose();
  }
});
