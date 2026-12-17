// Frames for the Background work panel with OpenCode 2.6.0 job progress: a video render at 42%, a queued
// video render (its progress names a step, not a share) and an image render, which reports none.
// Run each target separately (the other target's open fails and the test stands down):
//   nsh test --target web src/features/composer/dev/background-progress.screens.test.tsx
//   (Android) ~/.local/state/hoorse/gate-android/android-gate-runner.sh emulator-5556 384 <this file>
import { type App, open, test } from "nsh/test";

const COMPOSER_ENTRY = "./Entry.tsx";
const SESSION = "ses_fx_timeline";
const storage = {
  "@hoorse:dev/composer-route": `session:${SESSION}`,
  "@hoorse:dev/composer-jobs": JSON.stringify([
    {
      id: "vid_fx_teaser", kind: "video", status: "running", sessionID: SESSION, title: "Teaser cut, 8 s",
      path: "/work/promo/teaser.mp4", ageMs: 80_000, progress: { progress: 0.42, phase: "rendering" },
    },
    {
      id: "vid_fx_sting", kind: "video", status: "running", sessionID: SESSION, title: "Logo sting",
      path: "/work/promo/sting.mp4", ageMs: 12_000, progress: { message: "Queued" },
    },
    {
      id: "img_fx_poster", kind: "image", status: "running", sessionID: SESSION, title: "Poster",
      path: "/work/promo/poster.png", model: "gpt-image-2", ageMs: 20_000,
    },
  ]),
};

async function closeDrawer(app: App) {
  const drawer = "id:mobile-panel-agent-list";
  if (app.count(drawer) === 0 || (app.viewStyle(drawer)?.effectiveOpacity ?? 0) <= 0.5) return;
  await app.press("id:sidebar-close");
  await app.waitUntil(() => (app.viewStyle(drawer)?.effectiveOpacity ?? 0) === 0);
}

async function frames(target: Parameters<typeof open>[1], name: string) {
  const app = await open(COMPOSER_ENTRY, { ...target, storage, colorScheme: "dark" });
  await app.waitFor("id:session-composer", { timeout: 20_000 });
  if (app.count("id:launch-cover") > 0) await app.waitFor("id:launch-cover", { state: "gone", timeout: 15_000 });
  await closeDrawer(app);
  await app.waitFor("id:background-work-pill", { timeout: 15_000 });
  await app.press("id:background-work-pill");
  for (const id of ["vid_fx_teaser", "vid_fx_sting", "img_fx_poster"]) await app.waitFor(`id:background-work-${id}`);
  await app.wait(500);
  await app.screenshot(name);
  app.dispose();
}

async function available(target: Parameters<typeof open>[1]) {
  try {
    (await open(COMPOSER_ENTRY, { ...target, storage })).dispose();
    return true;
  } catch {
    return false;
  }
}

test("web: Background work with job progress, desktop and phone width", async () => {
  const desktop = { platform: "web" as const, width: 1280, height: 720 };
  if (!(await available(desktop))) return;
  await frames(desktop, "artifacts/background-progress/web-1280.png");
  await frames({ platform: "web" as const, width: 390, height: 844 }, "artifacts/background-progress/web-390.png");
}, 240_000);

test("android: Background work with job progress", async () => {
  const phone = { platform: "android" as const };
  if (!(await available(phone))) return;
  await frames(phone, "artifacts/mobile/android/background-progress.png");
}, 240_000);