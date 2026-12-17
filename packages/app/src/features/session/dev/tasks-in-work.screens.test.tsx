// Frames for the Tasks move: the session's task list in the Work column on a wide window (1920 x 1080, 1320 x 800 where the
// column still fits), the composer's Tasks pill where it does not (1200 x 800, which is a popover) and on the phone (390).
// The same file runs on the commit before the move, for the before frames. Saved to artifacts/tasks-in-work/.
//   nsh test --target web --browser <chrome-headless-shell> src/features/session/dev/tasks-in-work.screens.test.tsx
import { type App, open, test } from "nsh/test";
import { WORK_IDS } from "../../../core/fixtures";
import { createShot } from "../../../testing/screenshot";
import { WORK_ROUTE_KEY, WORK_TASKS_KEY } from "./WorkEntry";

const shot = createShot(500, (name: string) => `artifacts/tasks-in-work/${name}.png`);

async function frame(name: string, route: string, width: number, height: number, ready: (app: App) => Promise<void> = async () => {}) {
  using app = await open("./WorkEntry.tsx", {
    platform: "macos",
    colorScheme: "dark",
    width,
    height,
    storage: { [WORK_ROUTE_KEY]: route, [WORK_TASKS_KEY]: "open" },
  });
  await app.waitFor("id:session-header", { timeout: 20_000 });
  if (app.count("id:launch-cover") > 0) await app.waitFor("id:launch-cover", { state: "gone", timeout: 10_000 });
  // The list is 3 of 7 done: the pill reads "3/7 tasks", the column's section "3/7".
  await app.waitFor("text:/3\\/7/", { timeout: 20_000 });
  await ready(app);
  if (app.count("id:workspace-header-title") > 0) await app.hover("id:workspace-header-title");
  await shot(app, name);
}

test("1920 x 1080: a session with needs, links and tasks", async () => {
  await frame("1920x1080-card", WORK_IDS.card, 1920, 1080);
}, 120_000);

test("1920 x 1080: a session with tasks and nothing else", async () => {
  await frame("1920x1080-tasks-only", WORK_IDS.tasks, 1920, 1080);
}, 120_000);

test("1320 x 800: the column still fits beside the default sidebar", async () => {
  await frame("1320x800-card", WORK_IDS.card, 1320, 800);
}, 120_000);

test("1200 x 800: too narrow for the column, so the pill stays", async () => {
  await frame("1200x800-card", WORK_IDS.card, 1200, 800);
}, 120_000);

test("1200 x 800: the pill's panel", async () => {
  await frame("1200x800-card-pill-panel", WORK_IDS.card, 1200, 800, async (app) => {
    await app.press("id:agent-task-list-header");
    await app.waitFor("id:agent-task-list-header-panel");
  });
}, 120_000);

test("phone 390 x 844: the pill, unchanged", async () => {
  await frame("390x844-card", WORK_IDS.card, 390, 844);
}, 120_000);
