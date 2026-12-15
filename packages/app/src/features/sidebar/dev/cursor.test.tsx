// The sidebar's pointer cursors: this drives the sidebar into its states and `scripts/check-cursors.mjs sidebar` reads the
// cursors `nsh test --trace` prints (no NSH API reads one; docs/design.md 13.1).
import { expect, open, test } from "nsh/test";

const WINDOW = { platform: "macos" as const, width: 1200, height: 800 };

test("sidebar: rows, nav and kebabs take their states", async () => {
  const app = await open("./Entry.tsx", WINDOW);
  await app.waitFor("id:sidebar-session-row-ses_fx_idle");
  await app.hover("id:sidebar-session-row-ses_fx_idle");
  await app.waitFor("id:sidebar-session-kebab-ses_fx_idle");
  expect(app.count("id:sidebar-history")).toBe(1);
  app.dispose();
});
