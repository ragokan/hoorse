// Frames of New worktree and Remove worktree for review (before/after), on the Mac at 1440 and phone width 390:
//   nsh test --target web --browser <chrome-headless-shell> src/features/new-session/worktree.screens.test.tsx
// Frames go to artifacts/worktree-new/ (create it first). Each frame is its own case, so a tree without the feature
// still draws the frames it has.
import { open, test } from "nsh/test";

const COMPOSER = "../composer/dev/Entry.tsx";
const SIDEBAR = "../sidebar/dev/Entry.tsx";
const OUT = "artifacts/worktree-new";
const route = { "@hoorse:dev/composer-route": "new" };

async function launcher(width: number, height: number) {
  const app = await open(COMPOSER, { platform: "macos", width, height, storage: route, colorScheme: "dark" });
  await app.waitFor("id:workspace-create-submit");
  await app.waitFor("text:Aurora");
  // At phone width the launch cover fades and the agent drawer can open over the launcher: swipe it away.
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 15_000 }).catch(() => {});
  const drawer = "id:mobile-panel-agent-list";
  if (app.count(drawer) > 0) {
    await app.waitUntil(() => app.viewStyle(drawer)?.effectiveOpacity === 1).catch(() => undefined);
    if ((app.viewStyle(drawer)?.effectiveOpacity ?? 0) > 0.5) {
      await app.drag(drawer, { x: -width * 0.45 });
      await app.waitUntil(() => app.viewStyle(drawer)?.effectiveOpacity === 0);
    }
  }
  await app.wait(600);
  return app;
}

test("New session on the Mac at 1440", async () => {
  using app = await launcher(1440, 900);
  await app.screenshot(`${OUT}/new-session-mac-1440.png`);
});

test("New session on the Mac at 1440 with New worktree on", async () => {
  using app = await launcher(1440, 900);
  await app.press("id:new-session-worktree-toggle");
  await app.type("id:new-session-worktree-name", "retry-budget");
  await app.wait(300);
  await app.screenshot(`${OUT}/new-session-mac-1440-worktree.png`);
});

test("New session at phone width 390", async () => {
  using app = await launcher(390, 844);
  await app.screenshot(`${OUT}/new-session-phone-390.png`);
});

test("New session at phone width 390 with New worktree on", async () => {
  using app = await launcher(390, 844);
  await app.press("id:new-session-worktree-toggle");
  await app.wait(300);
  await app.screenshot(`${OUT}/new-session-phone-390-worktree.png`);
});

async function worktreeMenu() {
  const app = await open(SIDEBAR, { platform: "macos", width: 1440, height: 900, colorScheme: "dark" });
  await app.waitFor("id:sidebar-session-row-ses_fx_worktree");
  await app.rightClick("id:sidebar-session-row-ses_fx_worktree");
  await app.waitFor("text:Copy session ID");
  await app.wait(300);
  return app;
}

test("the worktree session's menu", async () => {
  using app = await worktreeMenu();
  await app.screenshot(`${OUT}/session-menu-mac-1440.png`);
});

test("the Remove worktree confirm", async () => {
  using app = await worktreeMenu();
  await app.press("id:sidebar-workspace-menu-remove-worktree-ses_fx_worktree");
  await app.waitFor("id:confirm-dialog");
  await app.wait(300);
  await app.screenshot(`${OUT}/remove-worktree-confirm-mac-1440.png`);
});

test("the menu of a session New worktree made", async () => {
  using app = await open(SIDEBAR, { platform: "macos", width: 1440, height: 900, colorScheme: "dark" });
  await app.waitFor("id:sidebar-session-row-ses_fx_idle");
  await app.host.send("dev.sidebar.new-worktree-session", { title: "Worktree row check" });
  await app.waitFor("text:Worktree row check");
  await app.wait(600);
  await app.rightClick("text:Worktree row check");
  await app.waitFor("text:Copy session ID");
  await app.wait(400);
  await app.screenshot(`${OUT}/new-worktree-session-menu-mac-1440.png`);
});
