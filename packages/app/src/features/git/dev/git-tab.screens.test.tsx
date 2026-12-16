// Frames of the fixed Git tab: desktop on a repository with changes, the non-repository empty
// state, and the phone side sheet with the tab row. Frames land in artifacts/git-tab/.
//   nsh test --target web --browser <chrome-headless-shell> src/features/git/dev/git-tab.screens.test.tsx
// Headless runs draw nothing: there the test only walks the screens.
import { type App, expect, open, test } from "nsh/test";
import { FOLDERS } from "../../../core/fixtures";

const ENTRY = "./Entry.tsx";
const ROUTE_KEY = "@hoorse:app/last-route";
const SESSION_ROUTE = JSON.stringify({ kind: "session", hostId: "local", sessionId: "ses_fx_idle" });
const PANEL_KEY = "@hoorse:app/side-panel";
const CLOSED_PANEL = JSON.stringify({ version: 1, width: 780, panels: { [`local\u0000${FOLDERS.aurora}\u0000ses_fx_idle`]: { tabs: [], activeTabId: "files", previewTabId: null, open: false } } });
const MAC = { platform: "macos" as const, width: 1440, height: 900, colorScheme: "dark" as const };
const PHONE = { platform: "web" as const, width: 412, height: 915, colorScheme: "dark" as const, safeArea: { top: 24, bottom: 24 } };

async function shot(app: App, name: string): Promise<void> {
  await app.wait(500);
  try {
    await app.screenshot(`artifacts/git-tab/${name}.png`);
  } catch (error) {
    if (!/real platform/.test(String(error))) throw error;
  }
}

test("desktop: a repository with changes in the Git tab", async () => {
  using app = await open(ENTRY, { ...MAC, storage: { [ROUTE_KEY]: SESSION_ROUTE, [PANEL_KEY]: CLOSED_PANEL } });
  await app.waitFor("id:session-composer", { timeout: 20_000 });
  await app.waitFor("id:composer-diff-stat-pill");
  await app.press("id:composer-diff-stat-pill");
  await app.waitFor("id:changes-tab");
  await app.waitFor("id:git-file-list");
  await app.waitFor("id:git-diff-list");
  expect(app.shows("id:git-wide-layout")).toBe(true);
  await shot(app, "desktop-git-repo");
});

test("desktop: the non-repository empty state in the Git tab", async () => {
  using app = await open(ENTRY, { ...MAC, storage: { [ROUTE_KEY]: SESSION_ROUTE, [PANEL_KEY]: CLOSED_PANEL } });
  await app.waitFor("id:session-composer", { timeout: 20_000 });
  await app.waitFor("id:composer-diff-stat-pill");
  await app.host.send("git.no-repo", { directory: FOLDERS.aurora });
  await app.host.send("git.open-changes");
  await app.waitFor("id:changes-tab");
  await app.waitFor("id:git-not-repo");
  expect(app.texts().some((text) => text.includes("Not a Git repository"))).toBe(true);
  await shot(app, "desktop-non-repo");
});

test("phone: the side sheet with the tab row on the Git tab", async () => {
  using app = await open(ENTRY, { ...PHONE, storage: { [ROUTE_KEY]: SESSION_ROUTE } });
  await app.waitFor("id:session-composer", { timeout: 20_000 });
  await app.waitFor("id:composer-diff-stat-pill");
  await app.press("id:composer-diff-stat-pill");
  await app.waitFor("id:changes-tab");
  await app.waitFor("id:git-file-list");
  await app.waitFor("id:side-panel-sheet-header");
  await shot(app, "phone-sheet-tabs");
});
