// `createSlot().Outlet` runs a registered component once: a signal its lazy children read (a sheet inside
// a provider, as the sidebar's Rename sheet) updates that part only, and the component's own state stays.
//   nsh test src/app/slot-outlet.test.tsx
import { expect, open, test } from "nsh/test";

test("a signal read by a slot component's lazy children doesn't run the component again", async () => {
  const app = await open("./testing/slot-outlet-app.tsx", { platform: "macos", width: 600, height: 400 });
  await app.waitFor("id:slot-content");
  expect(app.texts()).toContain("runs:1");
  await app.press("id:type");
  await app.waitFor("text:typed:x");
  await app.press("id:toggle");
  await app.waitFor("id:sheet");
  await app.press("id:toggle");
  await app.waitUntil(() => !app.shows("id:sheet"));
  expect(app.texts()).toContain("runs:1");
  // The component's state survived: it was never made again.
  expect(app.texts()).toContain("typed:x");
  app.dispose();
});