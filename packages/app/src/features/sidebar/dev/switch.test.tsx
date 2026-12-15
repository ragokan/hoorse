// Headless tests of a phone's chat switching ("instant switch"; sidebar/navigation.tsx `holdsDrawer`,
// opencode/index.ts `pullRoots`, `holdRunning`, `lingerLeft`): a chat the phone has kept, or keeps live while it
// runs, opens with its rows in the screen's first frame, under the drawer until it shows them; one it has to read
// opens at once on "Loading conversation". SwitchApp.tsx reads take 400 ms, on a manual clock.
//   nsh test -j 1 src/features/sidebar/dev/switch.test.tsx
// Real rendering, the swipe and the close's frames run on a phone (scripts/device-test.sh).
import { type App, expect, open, test } from "nsh/test";

const ENTRY = "./SwitchApp.tsx";
const ANDROID = { platform: "android" as const, width: 412, height: 915, safeArea: { top: 24, bottom: 24 }, clock: {} };
const ROUTE_KEY = "@hoorse:app/last-route";
const route = (app: App) => app.storage()[ROUTE_KEY] ?? "";
const row = (id: string) => `id:sidebar-session-row-${id}`;
const LOADING = "Loading conversation";
/** The chats' prompts (core/fixtures/data.ts `shortTurn`). */
const IDLE_PROMPT = "text:How do events flow from the API to the workers?";
const WORKING_PROMPT = "text:Add jittered retries to the dispatcher.";
const REVIEW_PROMPT = "text:Why does the scheduler test fail around midnight UTC?";

/** The drawer rests open or is sliding: its panel is drawn. */
const drawerShown = (app: App) => (app.viewStyle("id:mobile-panel-agent-list")?.effectiveOpacity ?? 0) > 0.5;

async function launch(): Promise<App> {
  const app = await open(ENTRY, ANDROID);
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 15_000 });
  return app;
}

async function openDrawer(app: App) {
  await app.waitUntil(() => drawerShown(app) || app.shows("id:header-menu-button"));
  if (!drawerShown(app)) await app.press("id:header-menu-button");
  await app.waitFor(row("ses_fx_idle"));
  // Past the 220 ms slide, and the reader looks for the chat.
  await app.wait(400);
}

/** Opens the chat from the drawer; `first` looks at the screen as the tap leaves it, before any wait. */
async function switchTo(app: App, id: string, first?: () => void) {
  await openDrawer(app);
  await app.press(row(id));
  first?.();
  await app.waitUntil(() => route(app).includes(`"sessionId":"${id}"`));
}

test("Android phone: a chat kept on the phone opens with its rows, after the sidebar read them into memory", async () => {
  const app = await launch();
  // The idle preload keeps the newest page of the main chats while the phone is left alone.
  await app.wait(30_000);
  // The screen's first frame has the kept rows: no "Loading conversation", no wait for the host or for
  // the phone's storage (SwitchApp.tsx `STORAGE_MS`).
  await switchTo(app, "ses_fx_idle", () => {
    expect(app.shows(IDLE_PROMPT)).toBe(true);
    expect(app.shows(LOADING)).toBe(false);
  });
  // The drawer closes over the drawn chat.
  await app.waitUntil(() => !drawerShown(app));
  app.dispose();
});

test("Android phone: a chat left while it runs opens again with its rows; a chat never read loads with the drawer closed", async () => {
  const app = await launch();
  // The host's reads only: no idle time for the preload.
  await switchTo(app, "ses_fx_working");
  await app.waitFor(WORKING_PROMPT, { timeout: 10_000 });
  await switchTo(app, "ses_fx_idle");
  await app.waitFor(IDLE_PROMPT, { timeout: 10_000 });
  // Back to the running chat: it stayed live, so its rows are there at once.
  await switchTo(app, "ses_fx_working", () => {
    expect(app.shows(WORKING_PROMPT)).toBe(true);
    expect(app.shows(LOADING)).toBe(false);
  });
  await app.waitUntil(() => !drawerShown(app));
  // A chat neither kept nor live: the drawer goes at once and the screen reads it.
  await openDrawer(app);
  await app.press(row("ses_fx_review"));
  await app.waitUntil(() => route(app).includes('"sessionId":"ses_fx_review"'));
  if (!app.shows(REVIEW_PROMPT)) expect(app.shows(LOADING)).toBe(true);
  await app.waitFor(REVIEW_PROMPT, { timeout: 10_000 });
  await app.waitUntil(() => !drawerShown(app));
  app.dispose();
});
