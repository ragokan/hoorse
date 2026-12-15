// The settings frame's pointer cursors: this opens the pages and `scripts/check-cursors.mjs settings` reads the cursors
// `nsh test --trace` prints (no NSH API reads one; docs/design.md 13.1).
import { expect, open, test } from "nsh/test";

const WINDOW = { platform: "macos" as const, width: 1200, height: 800 };
const at = (page: string) => ({ ...WINDOW, storage: { "@hoorse:dev/settings-route": JSON.stringify({ kind: "settings", page }) } });

test("settings: the sidebar items, the host picker and a page's rows and switches", async () => {
  const app = await open("./Entry.tsx", at("hosts"));
  await app.waitFor("id:settings-screen");
  await app.press("id:settings-section-appearance");
  await app.waitFor("id:settings-section-hosts");
  expect(app.count("id:settings-sidebar")).toBe(1);
  app.dispose();
});
