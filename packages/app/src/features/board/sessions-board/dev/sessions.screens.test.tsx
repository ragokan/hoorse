// Frames of the Sessions board over the fake Board source and its sessions fixture, drawn headless in Chrome:
//   nsh test --target web src/features/board/sessions-board/dev/sessions.screens.test.tsx
// Saved to artifacts/board-sessions/.
import { type App, open, test } from "nsh/test";

const ENTRY = "../../dev/Entry.tsx";
const SESSIONS = JSON.stringify({ kind: "board", view: "sessions" });
let drawn = true;

function storage(options: object = {}, prefs?: object) {
  return {
    "@hoorse:app/last-route": SESSIONS,
    "@hoorse:dev/board": JSON.stringify({ sessionsBoard: true, ...options }),
    ...(prefs ? { "@hoorse:board": JSON.stringify(prefs) } : {}),
  };
}

async function shot(app: App, name: string) {
  if (!drawn) return;
  try {
    await app.screenshot("artifacts/board-sessions/" + name + ".png");
  } catch (error) {
    if (!/real platform/.test(String(error))) throw error;
    drawn = false;
  }
}

const MAC = { platform: "macos" as const, width: 1440, height: 900, colorScheme: "dark" as const };
const PHONE = { width: 390, height: 844, safeArea: { top: 24, bottom: 24 }, colorScheme: "dark" as const };

async function ready(app: App) {
  await app.waitFor("id:sessions-card-ses_fx_sb_675", { timeout: 20_000 });
  await app.waitFor("id:sessions-waits-ses_fx_sb_701", { timeout: 20_000 });
  await app.wait(500);
}

test("01 Mac 1440: the four columns", async () => {
  using app = await open(ENTRY, { ...MAC, storage: storage() });
  await ready(app);
  await shot(app, "01-mac-1440");
});

test("02 Mac 1000: the columns scroll sideways", async () => {
  using app = await open(ENTRY, { ...MAC, width: 1000, storage: storage() });
  await ready(app);
  await shot(app, "02-mac-1000");
});

test("03 Mac 1760: Show unlinked adds Not linked (wide enough for all five)", async () => {
  using app = await open(ENTRY, { ...MAC, width: 1760, storage: storage({}, { view: "sessions", showUnlinked: true }) });
  await ready(app);
  await app.waitFor("id:sessions-column-unlinked", { timeout: 20_000 });
  await app.wait(300);
  await shot(app, "03-mac-show-unlinked");
});

test("04 Mac: the Link… menu", async () => {
  using app = await open(ENTRY, { ...MAC, storage: storage() });
  await ready(app);
  await app.press("id:sessions-link-button-ses_fx_working");
  await app.waitFor("id:sessions-link-option-northwind/aurora#387", { timeout: 20_000 });
  await app.wait(300);
  await shot(app, "04-mac-link-menu");
});

test("05 Phone: chips over Needs you", async () => {
  using app = await open(ENTRY, { ...PHONE, storage: storage() });
  await app.waitFor("id:sessions-chips", { timeout: 20_000 });
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 20_000 });
  await app.press("id:sessions-chip-needs");
  await app.waitFor("id:sessions-card-ses_fx_board_691", { timeout: 20_000 });
  await app.wait(400);
  await shot(app, "05-phone-needs");
});

test("06 Phone: Merged with Archive all", async () => {
  using app = await open(ENTRY, { ...PHONE, storage: storage() });
  await app.waitFor("id:sessions-chips", { timeout: 20_000 });
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 20_000 });
  await app.press("id:sessions-chip-merged");
  await app.waitFor("id:sessions-card-ses_fx_sb_675", { timeout: 20_000 });
  await app.wait(400);
  await shot(app, "06-phone-merged");
});

test("07 Phone: Waiting", async () => {
  using app = await open(ENTRY, { ...PHONE, storage: storage() });
  await app.waitFor("id:sessions-chips", { timeout: 20_000 });
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 20_000 });
  await app.press("id:sessions-chip-waiting");
  await app.waitFor("id:sessions-card-ses_fx_sb_701", { timeout: 20_000 });
  await app.wait(400);
  await shot(app, "07-phone-waiting");
});