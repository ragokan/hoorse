// Frames of the Work card at the Font weight steps: the Mac column and the phone's sheet, at −100, 0, +50 and +100. A screens test: the
// sweep skips it.
//   nsh test --target web --browser <chrome-headless-shell> src/features/work/dev/weights.screens.test.tsx
// Saved to artifacts/font-weight/work/ (the web target takes desktop platforms only, so the phone's sheet is a Mac window 390 wide).
import { open, test } from "nsh/test";

const KEY = "@hoorse:dev/work-card";
const SETTINGS_KEY = "@hoorse:app-settings";

for (const [variant, width, height] of [
  ["column", 1280, 720],
  ["sheet", 390, 844],
] as const) {
  for (const offset of [-100, 0, 50, 100] as const) {
    test(`${variant}: the Work card at Font weight ${offset > 0 ? "+" : ""}${offset}`, async () => {
      using app = await open("./Entry.tsx", {
        platform: "macos",
        width,
        height,
        colorScheme: "dark",
        storage: { [KEY]: JSON.stringify({ session: "card", variant }), [SETTINGS_KEY]: JSON.stringify({ textWeightOffset: offset }) },
      });
      await app.waitFor("id:work-card", { timeout: 20_000 });
      await app.waitFor("text:Run gh pr review 679");
      await app.wait(500);
      await app.screenshot(`artifacts/font-weight/work/work-${variant}-${offset > 0 ? "p" : offset < 0 ? "m" : ""}${Math.abs(offset)}.png`);
    }, 120_000);
  }
}
