// Frames for the composer's Move to background offer: the chip row without it, the offer pinned
// at the right after OpenCode's 3 s, and the running shell row settled as Backgrounded after it.
// Run each target separately (the other target's open fails and the test stands down):
//   nsh test --target macos src/features/composer/dev/background-pill.screens.test.tsx
//   scripts/device-test.sh android src/features/composer/dev/background-pill.screens.test.tsx
// A long Code Mode script, which is what an agent runs under full Code Mode, has its own frames, headless in Chrome:
//   nsh test --target web src/features/composer/dev/background-pill.screens.test.tsx   (artifacts/bg-offer/script-*.png)
import { type App, expect, open, test } from "nsh/test";

const COMPOSER_ENTRY = "./Entry.tsx";
const SESSION_ENTRY = "../../session/dev/Entry.tsx";
const ROUTE_KEY = "@hoorse:dev/composer-route";
const SHELLS_KEY = "@hoorse:dev/composer-shells";
const BLOCKING_SHELL_KEY = "@hoorse:dev/composer-blocking-shell";
const SESSION_ROUTE_KEY = "@hoorse:dev/session-route";

const storage = (blocking: object | null) => ({
  [ROUTE_KEY]: "session:ses_fx_timeline",
  [SHELLS_KEY]: JSON.stringify([{ sessionID: "ses_fx_timeline", title: "bun run dev" }]),
  ...(blocking ? { [BLOCKING_SHELL_KEY]: JSON.stringify(blocking) } : {}),
});

async function shot(app: App, platform: "macos" | "android", name: string) {
  await app.wait(500);
  const directory = platform === "macos" ? "artifacts" : "artifacts/mobile/android";
  await app.screenshot(`${directory}/background-pill-${name}.png`);
}

async function closeDrawer(app: App) {
  const drawer = "id:mobile-panel-agent-list";
  if (app.count(drawer) === 0 || (app.viewStyle(drawer)?.effectiveOpacity ?? 0) <= 0.5) return;
  await app.press("id:sidebar-close");
  await app.waitUntil(() => (app.viewStyle(drawer)?.effectiveOpacity ?? 0) === 0);
}

async function waitReady(app: App) {
  await app.waitFor("id:session-composer", { timeout: 20_000 });
  if (app.count("id:launch-cover") > 0) await app.waitFor("id:launch-cover", { state: "gone", timeout: 15_000 });
}

async function composerFrames(platform: "macos" | "android") {
  const target = platform === "macos" ? { platform: "macos" as const, width: 1200, height: 800 } : { platform: "android" as const };
  // Before the threshold: the row of chips, no offer.
  let app = await open(COMPOSER_ENTRY, { ...target, storage: storage(null), colorScheme: "dark" });
  await waitReady(app);
  await closeDrawer(app);
  await app.waitFor("id:agent-task-list-header");
  await app.waitFor("id:composer-mcp-pill");
  await app.waitFor("id:background-work-pill");
  expect(app.count("id:move-to-background")).toBe(0);
  await shot(app, platform, "01-before");
  app.dispose();

  // A long-running shell past OpenCode's 3 s: the offer is at the right end of the same row.
  app = await open(COMPOSER_ENTRY, { ...target, storage: storage({ sessionID: "ses_fx_timeline", ageMs: 4_000 }), colorScheme: "dark" });
  await waitReady(app);
  await closeDrawer(app);
  await app.waitFor("id:agent-task-list-header");
  await app.waitFor("id:composer-mcp-pill");
  await app.waitFor("id:background-work-pill");
  await app.waitFor("id:move-to-background");
  expect(app.accessibility("id:move-to-background")?.label).toBe("Move to background");
  await shot(app, platform, "02-pill");
  const pill = app.layout("id:move-to-background")!;
  if (platform === "macos") {
    const work = app.layout("id:background-work-pill")!;
    const dock = app.layout("id:dev-dock")!;
    expect(pill.x).toBeGreaterThan(work.x + work.width);
    expect(Math.abs(pill.x + pill.width - (dock.x + dock.width))).toBeLessThan(2);
  } else {
    // The chips scroll in their own viewport; the offer sits outside it, pinned to the row's right.
    const scroll = app.layout("id:composer-track-scroll")!;
    const composer = app.layout("id:message-input-surface")!;
    expect(pill.x).toBeGreaterThanOrEqual(scroll.x + scroll.width);
    expect(Math.abs(pill.x - (scroll.x + scroll.width) - 6)).toBeLessThan(2);
    expect(Math.abs(pill.x + pill.width - (composer.x + composer.width))).toBeLessThan(2);
  }
  await app.press("id:move-to-background");
  await app.waitFor("id:move-to-background", { state: "gone" });
  await shot(app, platform, "03-after");
  app.dispose();
}

async function sessionFrames(platform: "macos" | "android") {
  const target = platform === "macos" ? { platform: "macos" as const, width: 1200, height: 800 } : { platform: "android" as const };
  const app = await open(SESSION_ENTRY, { ...target, storage: { [SESSION_ROUTE_KEY]: "ses_tl_live_shell" }, colorScheme: "dark" });
  await app.waitFor("id:session-header", { timeout: 25_000 });
  if (app.count("id:launch-cover") > 0) await app.waitFor("id:launch-cover", { state: "gone", timeout: 15_000 });
  await closeDrawer(app);
  await app.waitFor("text:bun test --watch", { timeout: 15_000 });
  await app.waitFor("id:move-to-background", { timeout: 15_000 });
  await shot(app, platform, "04-session-running");
  await app.press("id:move-to-background");
  await app.waitFor("id:move-to-background", { state: "gone", timeout: 15_000 });
  await app.waitFor("text:Shell · Backgrounded", { timeout: 15_000 });
  await shot(app, platform, "05-session-backgrounded");
  app.dispose();
}

test("mac: Move to background frames", async () => {
  try {
    const probe = await open(COMPOSER_ENTRY, { platform: "macos" as const, width: 1200, height: 800, storage: storage(null) });
    probe.dispose();
  } catch {
    return;
  }
  await composerFrames("macos");
  await sessionFrames("macos");
}, 240_000);

test("android: Move to background frames", async () => {
  try {
    const probe = await open(COMPOSER_ENTRY, { platform: "android" as const, storage: storage(null) });
    probe.dispose();
  } catch {
    return;
  }
  await composerFrames("android");
  await sessionFrames("android");
}, 240_000);

// The web target takes a desktop platform only; a 390 pt viewport is the phone layout (isCompact is width-based).
async function scriptFrame(width: number, height: number, name: string) {
  const app = await open(COMPOSER_ENTRY, {
    platform: "macos" as const,
    width,
    height,
    colorScheme: "dark",
    // ses_fx_working: ses_fx_timeline keeps a permission request pending, which holds a script's offer back.
    storage: {
      [ROUTE_KEY]: "session:ses_fx_working",
      [SHELLS_KEY]: JSON.stringify([{ sessionID: "ses_fx_working", title: "bun run dev" }]),
      [BLOCKING_SHELL_KEY]: JSON.stringify({ sessionID: "ses_fx_working", script: true, ageMs: 4_000 }),
    },
  });
  await waitReady(app);
  await closeDrawer(app);
  await app.waitFor("id:background-work-pill");
  await app.wait(1_500);
  // The frame first: before the fix it shows the row with no offer while the script has run past 3 s.
  await app.screenshot(`artifacts/bg-offer/script-${name}.png`);
  await app.waitFor("id:move-to-background", { timeout: 5_000 });
  expect(app.accessibility("id:move-to-background")?.label).toBe("Move to background");
  app.dispose();
}

async function webOnly(run: () => Promise<void>) {
  try {
    const probe = await open(COMPOSER_ENTRY, { platform: "macos" as const, width: 1200, height: 800, storage: storage(null) });
    probe.dispose();
  } catch {
    return;
  }
  await run();
}

test("web: Move to background frames for a running Code Mode script, desktop", () => webOnly(() => scriptFrame(1200, 800, "desktop")), 240_000);
test("web: Move to background frames for a running Code Mode script, phone", () => webOnly(() => scriptFrame(390, 844, "phone")), 240_000);
