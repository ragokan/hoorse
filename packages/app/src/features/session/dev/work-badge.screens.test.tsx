// Frames for the Work count badge: the session header's Work button with counts 1, 8 and 12 (1200 x 800), and
// the phone's side-panel toggle at 390 x 844 (headless Chrome; the Android frames come from the device run). Saved to
// artifacts/work-badge/. Headless Chrome (no window):
//   nsh test --target web src/features/session/dev/work-badge.screens.test.tsx
//   scripts/device-test.sh android src/features/session/dev/work-badge.screens.test.tsx   (the phone's toggle on the emulator)
import { type App, open, test } from "nsh/test";
import { WORK_IDS } from "../../../core/fixtures";
import { createShot } from "../../../testing/screenshot";
import { WORK_NEEDS_KEY, WORK_ROUTE_KEY } from "./WorkEntry";

const ENTRY = "./WorkEntry.tsx";
const MAC = { platform: "macos" as const, width: 1200, height: 800 };
const PHONE = { platform: "macos" as const, width: 390, height: 844 };
const shot = createShot(500, (name: string) => `artifacts/work-badge/${name}.png`);
const storage = (needs: number) => ({ [WORK_ROUTE_KEY]: WORK_IDS.card, [WORK_NEEDS_KEY]: String(needs) });

async function openWork(options: Parameters<typeof open>[1]): Promise<App> {
  const app = await open(ENTRY, { colorScheme: "dark", ...options });
  await app.waitFor("id:session-header", { timeout: 20_000 });
  if (app.count("id:launch-cover") > 0) await app.waitFor("id:launch-cover", { state: "gone", timeout: 10_000 });
  return app;
}

for (const needs of [1, 8, 12]) {
  test(`header: the Work button with ${needs} need${needs === 1 ? "" : "s"}`, async () => {
    using app = await openWork({ ...MAC, storage: storage(needs) });
    await app.waitFor(`id:header-work-badge >> text:${needs}`);
    await app.hover("id:workspace-header-title");
    await shot(app, `header-${needs}`);
  }, 120_000);
}

for (const needs of [1, 12]) {
  test(`phone: the toggle with ${needs} need${needs === 1 ? "" : "s"}`, async () => {
    using app = await openWork({ ...PHONE, storage: storage(needs) });
    await app.waitFor("id:session-header >> id:compact-header");
    await app.waitFor(`id:side-panel-toggle-badge >> text:${needs}`);
    await shot(app, `phone-${needs}`);
  }, 120_000);
}
