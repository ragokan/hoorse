// Frames of the Board's alerts in the app, drawn headless in Chrome: the Sources sheet's "This device" group (Mac, phone),
// the item sheet a push tap opens (phone) and the item page a desktop alert's press opens (Mac).
//   nsh test --target web src/features/push/dev/alerts.screens.test.tsx
// Saved to artifacts/board-alerts/.
import { type App, open, test } from "nsh/test";
import { ALERT_KEY, PRESS_KEY, TAP_KEY } from "./Entry";

const REF = "northwind/aurora#702";
const LAST_ROUTE = { "@hoorse:app/last-route": JSON.stringify({ kind: "board" }) };
let drawn = true;

async function shot(app: App, name: string) {
  if (!drawn) return;
  try {
    await app.screenshot("artifacts/board-alerts/" + name + ".png");
  } catch (error) {
    if (!/real platform/.test(String(error))) throw error;
    drawn = false;
  }
}

// The web target draws desktop platforms only: the phone is a Mac window 390 pt wide (the compact layout).
async function sources(width: number, height: number): Promise<App> {
  const app = await open("../../board/sources/dev/Entry.tsx", { platform: "macos", width, height, storage: { "@hoorse:dev/board-sources": "{}" } });
  await app.waitFor("id:sources-project-row", { timeout: 20_000 });
  await app.waitFor("id:sources-notify-row", { timeout: 20_000 });
  // The group ends the sheet: scroll it into view where the sheet is taller than the window.
  await app.scroll("id:sources-body", 1_000).catch(() => undefined);
  await app.wait(300);
  return app;
}

test("01 mac sources this device", async () => {
  using app = await sources(1440, 900);
  await shot(app, "01-mac-sources-this-device");
});

test("02 phone sources this device", async () => {
  using app = await sources(390, 844);
  await shot(app, "02-phone-sources-this-device");
});

test("03 phone item sheet from a push tap", async () => {
  using app = await open("./Entry.tsx", {
    platform: "macos",
    width: 390,
    height: 844,
    storage: { ...LAST_ROUTE, [TAP_KEY]: JSON.stringify({ serverId: "srv_fixture", board: REF }) },
  });
  await app.waitFor("id:board-item-sheet", { timeout: 30_000 });
  await app.wait(800);
  await shot(app, "03-phone-item-sheet-from-push");
});

test("04 mac item page from a desktop alert", async () => {
  const alert = {
    id: "alert-1",
    notification: { title: "Checks failed on your pull request", body: "#702 Move the product into apps/web (#691) · aurora", data: { serverId: "srv_fixture", board: REF } },
  };
  using app = await open("./Entry.tsx", {
    platform: "macos",
    width: 1440,
    height: 900,
    storage: { ...LAST_ROUTE, [ALERT_KEY]: JSON.stringify(alert), [PRESS_KEY]: "1" },
  });
  await app.waitFor("id:board-item-slot", { timeout: 30_000 });
  await app.wait(800);
  await shot(app, "04-mac-item-page-from-alert");
});
