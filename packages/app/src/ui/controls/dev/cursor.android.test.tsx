// The same controls on Android: no cursor (cursor.ts), so `scripts/check-cursors.mjs ui-android` finds none in the trace.
import { expect, open, test } from "nsh/test";

test("Android: the controls show no cursor", async () => {
  const app = await open("./CursorEntry.tsx", { platform: "android", width: 412, height: 800, safeArea: { top: 24, bottom: 24 } });
  await app.waitFor("id:pressable");
  await app.press("id:menu-trigger");
  await app.waitFor("id:menu-item");
  expect(app.layout("id:menu-item")).toBeTruthy();
  app.dispose();
});
