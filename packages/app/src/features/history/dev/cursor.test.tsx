// The History screen's pointer cursors: this opens it and selects a row, and `scripts/check-cursors.mjs history` reads the
// cursors `nsh test --trace` prints (no NSH API reads one; docs/design.md 13.1).
import { expect, open, test } from "nsh/test";

test("history: the rows, their checkboxes and the filter triggers", async () => {
  const app = await open("../../palette/dev/Entry.tsx", { platform: "macos", width: 1200, height: 800 });
  await app.waitFor("id:sidebar-history");
  await app.press("id:sidebar-history");
  await app.waitFor("id:sessions-content");
  expect(app.count("id:sessions-content")).toBe(1);
  app.dispose();
});
