// The sidebar's first render over 300 folders on a real device (scripts/device-test.sh android
// src/features/sidebar/dev/bench300.device.test.tsx): 300 sessions in 300 folders, so 300 folder
// identities resolve during the first render. Logs BENCH300 firstRowMs (open to the first bench
// row) and settleMs (open to the last bench row, scrolling the virtual list), then screenshots.
// Before/after pairs run this same test on the commit before the store batching fix and on tip.
import { expect, open, test } from "nsh/test";

const ENTRY = "./bench300-entry.tsx";
const row = (id: string) => `id:sidebar-session-row-${id}`;

test("sidebar first render with 300 folders", async () => {
  const started = Date.now();
  const app = await open(ENTRY, {});
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 20_000 });
  const drawerOpen = () => (app.viewStyle("id:mobile-panel-agent-list")?.effectiveOpacity ?? 0) > 0.5;
  const sidebarShows = () => app.shows("id:sidebar-frame") || app.shows("id:sidebar-close");
  await app.waitUntil(() => sidebarShows() || drawerOpen() || app.shows("id:header-menu-button"), { timeout: 20_000 });
  if (!sidebarShows() && !drawerOpen()) await app.press("id:header-menu-button");
  await app.waitFor(row("ses_bench300_0"), { timeout: 20_000 });
  const firstRowMs = Date.now() - started;
  // Scroll the virtual list to the last bench folder's row: every folder answer has published
  // (and every held row released) by the time it can show.
  const deadline = Date.now() + 30_000;
  while (!app.shows(row("ses_bench300_299"))) {
    if (Date.now() > deadline) throw new Error("bench300: the last row never showed");
    await app.scroll("id:sidebar-scroll", 20000);
    await app.wait(80);
  }
  const settleMs = Date.now() - started;
  console.log(`BENCH300 firstRowMs=${firstRowMs} settleMs=${settleMs}`);
  expect(firstRowMs).toBeGreaterThan(0);
  await app.screenshot("artifacts/mobile/android/bench300-last.png");
  app.dispose();
});