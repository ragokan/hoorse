// Frames of hiding projects: the Project picker before and after the throwaway rule, its Hide button and toast, and
// Settings › Projects' Hidden projects with Show. A screenshots-only run (skipped by the headless sweep):
//   mkdir -p artifacts/hide-temp-projects && nsh test --target web src/features/new-session/hidden-projects.screens.test.tsx
// The phone frames are the same width-compact layout at 390 pt (`--target web` takes desktop platforms only); the
// Android emulator runs dev/MobileHiddenProjectsApp.tsx through scripts/device-test.sh (HIDE_PROJECTS_DEVICE=1).
import { type App, expect, open, test } from "nsh/test";

const KEY = "@hoorse:dev/hidden-projects";
const ROUTE_KEY = "@hoorse:dev/hidden-projects-route";
const OUT = "artifacts/hide-temp-projects";

const WINDOWS = {
  desktop: { platform: "macos" as const, width: 1200, height: 1150 },
  phone: { platform: "macos" as const, width: 390, height: 844 },
};

const option = (id: string) => `id:new-workspace-project-picker-option-srv_fixture:${id}`;
const hide = (id: string) => `id:new-workspace-project-picker-hide-${id}`;

async function launch(window: (typeof WINDOWS)[keyof typeof WINDOWS], mode: string, route: object) {
  const app = await open("../../../dev/HiddenProjectsApp.tsx", {
    ...window,
    colorScheme: "dark",
    storage: { [ROUTE_KEY]: JSON.stringify(route), [KEY]: mode },
  });
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 15_000 }).catch(() => {});
  // A compact window starts with its drawer open: close it.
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

for (const [name, window] of Object.entries(WINDOWS)) {
  test(`${name}: the Project picker before and after the throwaway rule, then Hide and Undo`, async () => {
    const before = await launch(window, "before", { kind: "new", hostId: "local" });
    await openPicker(before, option("prj_hard"));
    expect(before.shows(option("prj_b20"))).toBe(true);
    await before.screenshot(`${OUT}/${name}-1-picker-before.png`);
    await before.scroll(option("prj_b20"), 600);
    await before.wait(400);
    await before.screenshot(`${OUT}/${name}-1b-picker-before-scrolled.png`);
    before.dispose();

    const after = await launch(window, "after", { kind: "new", hostId: "local" });
    await openPicker(after, option("prj_verify"));
    // The throwaway folders are gone; b20 and verify (under ~/.local/state) stay, each with a Hide button.
    for (const id of ["prj_hard", "prj_imgtest", "prj_smoke", "prj_scratch_1", "prj_session_dir"]) expect(after.count(option(id))).toBe(0);
    await after.waitFor(hide("prj_b20"));
    await after.screenshot(`${OUT}/${name}-2-picker-after.png`);
    await after.scroll(option("prj_b20"), 600);
    await after.wait(400);
    await after.screenshot(`${OUT}/${name}-2b-picker-after-scrolled.png`);
    await after.press(hide("prj_verify"));
    await after.waitUntil(() => !after.shows(option("prj_verify")));
    await after.waitFor("text:Undo");
    await after.wait(300);
    await after.screenshot(`${OUT}/${name}-3-hide-and-toast.png`);
    // Undo shows it again; the toast press closed the picker, so open it to see the project back.
    await after.press("text:Undo");
    await after.wait(500);
    // The phone's sheet stays open under the toast; the desktop popover closes.
    if (!after.shows(option("prj_b20"))) await openPicker(after, option("prj_verify"));
    else await after.waitFor(option("prj_verify"));
    await after.screenshot(`${OUT}/${name}-4-undo.png`);
    after.dispose();
  }, 120000);

  test(`${name}: Settings › Projects lists what is hidden, and Show brings it back`, async () => {
    const route = { kind: "settings", page: "projects", hostId: "local" };
    const app = await launch(window, "after:prj_b20,prj_verify", route);
    await app.waitFor("id:projects-hidden", { timeout: 15_000 });
    await app.waitFor("id:project-show-prj_b20");
    await app.wait(300);
    // The throwaway folders are in neither list.
    expect(app.count("id:project-hide-prj_hard")).toBe(0);
    expect(app.count("id:project-show-prj_hard")).toBe(0);
    await app.screenshot(`${OUT}/${name}-5-settings-hidden-projects.png`);
    await app.scroll("id:projects-hidden", 600);
    await app.wait(300);
    await app.screenshot(`${OUT}/${name}-5b-settings-hidden-scrolled.png`);
    await app.press("id:project-show-prj_b20");
    await app.waitFor("id:project-hide-prj_b20");
    await app.wait(300);
    await app.screenshot(`${OUT}/${name}-6-settings-after-show.png`);
    app.dispose();
  }, 120000);
}
