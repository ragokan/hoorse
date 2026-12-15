// Real-platform screenshots of the Changes tab: the wide column (list + split diff, tree, nested
// repositories and the switcher) and the phone sheet (list, then the drill-in with its Back button).
// Screenshots go to artifacts/mobile/<platform>/changes-*.png on devices, artifacts/git-changes/ on web.
//   scripts/device-test.sh android src/features/git/dev/changes.screens.test.tsx
//   nsh test --target web src/features/git/dev/changes.screens.test.tsx
// Headless runs draw nothing: there the tests only walk the screens.
import { type App, expect, open, test } from "nsh/test";
import { FOLDERS } from "../../../core/fixtures";

const ENTRY = "./Entry.tsx";
const ROUTE_KEY = "@hoorse:app/last-route";
const SESSION_ROUTE = JSON.stringify({ kind: "session", hostId: "local", sessionId: "ses_fx_idle" });
const PANEL_KEY = "@hoorse:app/side-panel";
const CLOSED_PANEL = JSON.stringify({ version: 1, width: 780, panels: { [`local\u0000${FOLDERS.aurora}\u0000ses_fx_idle`]: { tabs: [], activeTabId: "files", previewTabId: null, open: false } } });

async function platformOf(app: App): Promise<string> {
  try {
    await app.waitUntil(() => Boolean(app.storage()["harness.platform"]), { timeout: 5_000 });
  } catch {
    // web and headless may not expose the storage marker: the platform is in the bundle's device size.
  }
  return app.storage()["harness.platform"] ?? "headless";
}

async function shot(app: App, name: string): Promise<void> {
  await app.wait(400);
  const platform = app.storage()["harness.platform"] ?? "headless";
  const directory = platform === "web" ? "artifacts/git-changes" : `artifacts/mobile/${platform}`;
  try {
    await app.screenshot(`${directory}/${name}.png`);
  } catch (error) {
    // A headless run draws nothing: there it only walks the screens.
    if (!/real platform|draws nothing|headless/i.test(String(error))) throw error;
  }
}

test("the Changes tab, wide: file list, split diff, tree and nested repositories", async () => {
  // The web target supplies the viewport; a device has the device's own (the iPad is wide).
  const env = process.env.NSH_TEST_TARGET === "web" ? { platform: "web" as const, width: 1440, height: 900 } : {};
  using app = await open(ENTRY, {
    ...env,
    colorScheme: "dark",
    storage: { [ROUTE_KEY]: SESSION_ROUTE, [PANEL_KEY]: CLOSED_PANEL },
  });
  await app.waitFor("id:session-composer", { timeout: 20_000 });
  await app.waitFor("id:composer-diff-stat-pill");
  await shot(app, "changes-wide-pill");
  await app.press("id:composer-diff-stat-pill");
  await app.waitFor("id:changes-tab");
  await app.waitFor("id:git-file-list");
  // Narrow devices present the sheet: the wide frames are only for a wide column.
  if (!app.shows("id:git-wide-layout")) {
    await shot(app, "changes-compact");
    return;
  }
  await app.waitFor("id:git-diff-list");
  await app.waitFor("id:git-diff-split-row");
  await shot(app, "changes-wide");
  await app.press("id:git-diff-unified");
  await app.waitFor("id:git-diff-line");
  await shot(app, "changes-wide-unified");
  await app.press("id:git-diff-split");
  await app.press("id:git-list-tree-toggle");
  await app.waitFor("id:git-dir-unstaged-src");
  await shot(app, "changes-wide-tree");
  await app.press("id:git-list-tree-toggle");
  // Nested repositories: the switcher and the summed pill (alpha + beta uncommitted, alpha's commit ahead).
  await app.host.send("git.nested");
  await app.waitFor("id:git-repo-switcher");
  await shot(app, "changes-wide-nested");
  await app.press("id:git-repo-switcher");
  await app.waitFor("id:git-repo-option-beta");
  await shot(app, "changes-wide-switcher");
  await app.press("id:git-repo-option-beta");
  await app.waitFor("id:git-file-unstaged-b.txt");
  await shot(app, "changes-wide-beta");
});

test("the Changes tab, phone: the sheet list and the drill-in diff", async () => {
  using app = await open(ENTRY, {
    colorScheme: "dark",
    storage: { [ROUTE_KEY]: SESSION_ROUTE },
  });
  await app.waitFor("id:session-composer", { timeout: 20_000 });
  await app.waitFor("id:composer-diff-stat-pill");
  await app.press("id:composer-diff-stat-pill");
  await app.waitFor("id:changes-tab");
  await app.waitFor("id:git-file-list");
  await shot(app, "changes-phone-list");
  await app.press("id:git-file-unstaged-src/dispatch/backoff.ts");
  await app.waitFor("id:git-diff-list");
  await app.waitFor("id:git-drill-back");
  await shot(app, "changes-phone-diff");
  const back = app.layout("id:git-drill-back")!;
  expect(back.width).toBeGreaterThanOrEqual(43);
  expect(back.height).toBeGreaterThanOrEqual(43);
  await app.press("id:git-drill-back");
  await app.waitFor("id:git-file-list");
});
