// Real-platform frames of Track C inside the app's Changes tab (desktop column at 1440x900,
// bottom sheet on the Android emulator): the commit box, branch button + sheet, the dirty-branch
// dialog, sync actions with the overflow menu, the commits list and a commit diff.
// Run each target separately; a test stands down for a target it cannot run on:
//   nsh test --target web --browser <chrome-headless-shell> src/features/git/dev/git.screens.test.tsx  (1440x900 -> artifacts/git-c-web/)
//   nsh test --target macos src/features/git/dev/git.screens.test.tsx      (real AppKit window -> artifacts/git-c/)
//   scripts/device-test.sh android src/features/git/dev/git.screens.test.tsx (artifacts/mobile/android/)
// A plain headless run draws nothing but walks the same states at emulated sizes.
import { type App, expect, open, test } from "nsh/test";
import { FOLDERS } from "../../../core/fixtures";

const ENTRY = "./Entry.tsx";
const ROUTE_KEY = "@hoorse:app/last-route";
const SESSION_ROUTE = JSON.stringify({ kind: "session", hostId: "local", sessionId: "ses_fx_idle" });
const PANEL_KEY = "@hoorse:app/side-panel";
const CLOSED_PANEL = JSON.stringify({ version: 1, width: 780, panels: { [`local\u0000${FOLDERS.aurora}\u0000ses_fx_idle`]: { tabs: [], activeTabId: "files", previewTabId: null, open: false } } });
const PHONE = { platform: "android" as const, width: 412, height: 915, safeArea: { top: 24, bottom: 24 } };
const BACKOFF_PATCH =
  "@@ -1,3 +1,4 @@\n export function backoff(attempt: number): number {\n-  return Math.min(30_000, 2 ** attempt * 100);\n+  const base = Math.min(30_000, 2 ** attempt * 100);\n+  return Math.round(Math.random() * base);\n }";

async function shot(app: App, path: string): Promise<void> {
  await app.wait(450);
  try {
    await app.screenshot(path);
  } catch (error) {
    // A headless run draws nothing: it still walks every state.
    if (!/real platform|draws nothing|headless/i.test(String(error))) throw error;
  }
}

async function patchBranches(app: App): Promise<void> {
  await app.host.send("git.repo", {
    directory: FOLDERS.aurora,
    patch: { branches: ["feature/retry", "fix/timeout"] },
  });
  await app.wait(250);
}

async function patchCommit(app: App): Promise<void> {
  await app.host.send("git.repo", {
    directory: FOLDERS.aurora,
    patch: {
      ahead: 1,
      commits: [
        {
          sha: "a1b2c3d4e5f6",
          shortSha: "a1b2c3d",
          subject: "Add jittered retry backoff",
          authorName: "Fixture Author",
          authorDate: "2026-12-15T10:00:00.000Z",
          isOnRemote: false,
          files: [{ file: "src/dispatch/backoff.ts", status: "modified", additions: 2, deletions: 1, patch: BACKOFF_PATCH }],
        },
      ],
    },
  });
  await app.waitFor("id:git-commit-row-a1b2c3d4e5f6");
}

test("Desktop 1440: Changes tab with the real Track C commit box, branch sheet, dirty dialog, sync menu, history and commit diff", async () => {
  // The desktop viewport at 1440x900 with the side panel open: real AppKit window on --target macos
  // (clamped to the host display), the browser viewport on --target web, emulated in a headless run.
  // A phone target refuses width/height and stands down here; the Android test runs there.
  let app: App;
  try {
    app = await open(ENTRY, {
      width: 1440,
      height: 900,
      colorScheme: "dark",
      storage: { [ROUTE_KEY]: SESSION_ROUTE, [PANEL_KEY]: CLOSED_PANEL },
    });
  } catch (error) {
    if (/unsupported on --target (android|ios)/.test(String(error))) return;
    throw error;
  }
  // On --target web the app reports itself as web; its frames go to their own folder so they do
  // not overwrite the real Mac window's frames when both are pulled back.
  const dir = app.storage()["harness.platform"] === "web" ? "artifacts/git-c-web" : "artifacts/git-c";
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
  await shot(app, `${dir}/c-mac-01-changes.png`);

  // Branch sheet with the branch list.
  await patchBranches(app);
  await app.press("id:git-branch-button");
  await app.waitFor("id:git-branch-row-feature/retry");
  await shot(app, `${dir}/c-mac-02-branch-sheet.png`);

  // Switching to a branch with a dirty tree asks how to carry the changes.
  await app.press("id:git-branch-row-feature/retry");
  await app.waitFor("id:git-dirty-dialog");
  await shot(app, `${dir}/c-mac-03-dirty-dialog.png`);
  await app.press("id:git-dirty-cancel");
  await app.waitUntil(() => !app.shows("id:git-dirty-dialog"));
  await app.press("id:git-branch-close");
  await app.waitUntil(() => !app.shows("id:git-branch-sheet"));

  // Sync overflow as an anchored popover.
  await app.press("id:git-sync-overflow");
  await app.waitFor("id:git-sync-fetch");
  await shot(app, `${dir}/c-mac-04-sync-menu.png`);
  await app.press("id:git-sync-fetch");
  await app.waitUntil(() => !app.shows("id:git-sync-fetch"));
  // Let the sync toast clear so it does not sit over the next frames.
  await app.waitUntil(() => !app.shows("id:git-sync-toast"), { timeout: 5000 });

  // A commit ahead: the history row and its commit diff.
  await patchCommit(app);
  await shot(app, `${dir}/c-mac-05-history.png`);
  await app.press("id:git-commit-row-a1b2c3d4e5f6");
  await app.waitFor("id:git-commit-diff-list");
  await app.waitFor("id:git-commit-file-src/dispatch/backoff.ts");
  expect(app.texts()).toContain("Commit a1b2c3d · aurora");
  await shot(app, `${dir}/c-mac-06-commit-diff.png`);
  app.dispose();
}, 180_000);

test("Android phone: Changes sheet with the real Track C commit box, branch sheet, dirty dialog, sync sheet, history and commit diff", async () => {
  // A real Android device supplies its own viewport and refuses the emulated phone size; it opens
  // the app without viewport options. A headless run opens the emulated phone viewport. Desktop
  // and web targets refuse the emulated platform and stand down here (the desktop test covers them).
  let app: App;
  try {
    app = await open(ENTRY, { ...PHONE, colorScheme: "dark", storage: { [ROUTE_KEY]: SESSION_ROUTE } });
  } catch (error) {
    const message = String(error);
    if (/unsupported on --target android/.test(message)) {
      app = await open(ENTRY, { colorScheme: "dark", storage: { [ROUTE_KEY]: SESSION_ROUTE } });
    } else if (/unsupported on --target (macos|web|ios)/.test(message)) {
      return;
    } else {
      throw error;
    }
  }
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 20_000 });
  await app.waitFor("id:session-composer", { timeout: 20_000 });
  await app.waitFor("id:composer-diff-stat-pill");
  await app.press("id:composer-diff-stat-pill");
  await app.waitFor("id:changes-tab");
  await app.waitFor("id:git-file-list");
  await app.waitFor("id:git-commit-box");
  await app.waitFor("id:git-history-section");
  await patchBranches(app);
  await shot(app, "artifacts/mobile/android/c-android-01-changes.png");

  // Branch sheet as a bottom sheet.
  await app.press("id:git-branch-button");
  await app.waitFor("id:git-branch-row-feature/retry");
  await shot(app, "artifacts/mobile/android/c-android-02-branch-sheet.png");

  // Dirty-branch dialog as a bottom sheet.
  await app.press("id:git-branch-row-feature/retry");
  await app.waitFor("id:git-dirty-dialog");
  await shot(app, "artifacts/mobile/android/c-android-03-dirty-dialog.png");
  await app.press("id:git-dirty-cancel");
  await app.waitUntil(() => !app.shows("id:git-dirty-dialog"));
  await app.press("id:git-branch-close");
  await app.waitUntil(() => !app.shows("id:git-branch-sheet"));

  // Sync overflow as a bottom sheet titled for the repository.
  await app.press("id:git-sync-overflow");
  await app.waitFor("id:git-sync-menu-title");
  await shot(app, "artifacts/mobile/android/c-android-04-sync-sheet.png");
  await app.press("id:git-sync-fetch");
  await app.waitUntil(() => !app.shows("id:git-sync-fetch"));
  await app.waitUntil(() => !app.shows("id:git-sync-toast"), { timeout: 5000 });

  // History row and the commit diff.
  await patchCommit(app);
  await shot(app, "artifacts/mobile/android/c-android-05-history.png");
  await app.press("id:git-commit-row-a1b2c3d4e5f6");
  await app.waitFor("id:git-commit-diff-list");
  await app.waitFor("id:git-commit-file-src/dispatch/backoff.ts");
  await shot(app, "artifacts/mobile/android/c-android-06-commit-diff.png");
  app.dispose();
}, 180_000);
