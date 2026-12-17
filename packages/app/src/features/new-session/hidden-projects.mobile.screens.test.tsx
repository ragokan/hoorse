// Hiding projects on a real phone (the script supplies the device's viewport): the Project picker with the throwaway
// rule, Hide and Undo, and Settings › Projects' Hidden projects with Show.
//   scripts/device-test.sh android src/features/new-session/hidden-projects.mobile.screens.test.tsx
// (the browser frames: hidden-projects.screens.test.tsx).
import { type App, expect, open, test } from "nsh/test";

const ENTRY = "../../../dev/MobileHiddenProjectsApp.tsx";
const OUT = "artifacts/mobile/android/hide-temp-projects";
const option = (id: string) => `id:new-workspace-project-picker-option-srv_fixture:${id}`;

async function launch(mode: string, route: object) {
  const app = await open(ENTRY, {
    colorScheme: "dark",
    storage: { "@hoorse:dev/hidden-projects-route": JSON.stringify(route), "@hoorse:dev/hidden-projects": mode },
  });
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 20_000 }).catch(() => {});
  await app.waitUntil(() => Boolean(app.storage()["harness.platform"]));
  const drawer = "id:mobile-panel-agent-list";
  if (app.count(drawer) > 0 && (app.viewStyle(drawer)?.effectiveOpacity ?? 0) > 0.5) {
    await app.press("id:sidebar-close").catch(() => {});
    await app.waitUntil(() => app.viewStyle(drawer)?.effectiveOpacity === 0).catch(() => {});
  }
  return app;
}

async function openPicker(app: App, ready: string) {
  await app.waitFor("id:new-workspace-project-picker-trigger", { timeout: 15_000 });
  await app.press("id:new-workspace-project-picker-trigger");
  await app.waitFor(ready, { timeout: 15_000 });
  await app.wait(450);
}

test("android: the Project picker before and after the throwaway rule, then Hide and Undo", async () => {
  const before = await launch("before", { kind: "new", hostId: "local" });
  await openPicker(before, option("prj_hard"));
  await before.screenshot(`${OUT}-1-picker-before.png`);
  await before.scroll(option("prj_b20"), 600);
  await before.wait(400);
  await before.screenshot(`${OUT}-1b-picker-before-scrolled.png`);
  before.dispose();

  const after = await launch("after", { kind: "new", hostId: "local" });
  await openPicker(after, option("prj_verify"));
  for (const id of ["prj_hard", "prj_imgtest", "prj_smoke", "prj_scratch_1", "prj_session_dir"]) expect(after.count(option(id))).toBe(0);
  await after.screenshot(`${OUT}-2-picker-after.png`);
  await after.scroll(option("prj_b20"), 600);
  await after.wait(400);
  await after.screenshot(`${OUT}-2b-picker-after-scrolled.png`);
  await after.press(`id:new-workspace-project-picker-hide-prj_verify`);
  await after.waitFor("text:Undo");
  await after.wait(300);
  await after.screenshot(`${OUT}-3-hide-and-toast.png`);
  await after.press("text:Undo");
  await openPicker(after, option("prj_verify"));
  await after.screenshot(`${OUT}-4-undo.png`);
  after.dispose();
}, 180000);

test("android: Settings › Projects lists what is hidden, and Show brings it back", async () => {
  const app = await launch("after:prj_b20,prj_verify", { kind: "settings", page: "projects", hostId: "local" });
  await app.waitFor("id:projects-hidden", { timeout: 20_000 });
  await app.waitFor("id:project-show-prj_b20");
  await app.wait(300);
  expect(app.count("id:project-show-prj_hard")).toBe(0);
  await app.screenshot(`${OUT}-5-settings-hidden-projects.png`);
  await app.scroll("id:projects-hidden", 600);
  await app.wait(300);
  await app.screenshot(`${OUT}-5b-settings-hidden-scrolled.png`);
  await app.press("id:project-show-prj_b20");
  await app.waitFor("id:project-hide-prj_b20");
  await app.wait(300);
  await app.screenshot(`${OUT}-6-settings-after-show.png`);
  app.dispose();
}, 180000);
