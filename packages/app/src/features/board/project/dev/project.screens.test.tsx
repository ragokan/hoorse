// Screens of the Project view over the Board fixture, drawn headless in Chrome:
//   nsh test --target web src/features/board/project/dev/project.screens.test.tsx
// Saved to artifacts/board-project/.
import { type App, open, test } from "nsh/test";

const KEY = "@hoorse:dev/board-project";
let drawn = true;

async function frame(variant: string, width: number, height: number, prefs?: object): Promise<App> {
  const app = await open("./Entry.tsx", {
    platform: "macos",
    width,
    height,
    storage: {
      [KEY]: JSON.stringify({ variant }),
      ...(prefs ? { "@hoorse:board": JSON.stringify(prefs) } : {}),
    },
  });
  await app.wait(400);
  return app;
}

async function shot(app: App, name: string) {
  if (!drawn) return;
  try {
    await app.screenshot("artifacts/board-project/" + name + ".png");
  } catch (error) {
    if (!/real platform/.test(String(error))) throw error;
    drawn = false;
  }
}

test("01 Mac 1440: Project Team", async () => {
  using app = await frame("team", 1440, 900);
  await app.waitFor("id:project-column-code-review", { timeout: 20_000 });
  await app.wait(300);
  await shot(app, "01-mac-1440-team");
});

test("02 Mac 1440: Project Mine", async () => {
  using app = await frame("team", 1440, 900, { mineOnly: true, startFolders: {} });
  await app.waitFor("id:project-column-code-review", { timeout: 20_000 });
  await app.waitFor("id:project-card-northwind/aurora#691");
  await app.waitFor("text:Billing webhooks: one handler for every payment event", { state: "gone" });
  await app.wait(300);
  await shot(app, "02-mac-1440-mine");
});

test("03 phone 390: chips on Code Review", async () => {
  using app = await frame("team", 390, 844);
  await app.waitFor("id:project-chip-code-review", { timeout: 20_000 });
  await app.press("id:project-chip-code-review");
  await app.waitFor("id:project-card-northwind/aurora#691");
  await app.wait(300);
  await shot(app, "03-phone-390-code-review");
});

test("04 phone 390: chips on Done", async () => {
  using app = await frame("team", 390, 844);
  await app.waitFor("id:project-chip-done", { timeout: 20_000 });
  await app.press("id:project-chip-done");
  await app.waitFor("id:project-column-done");
  await app.wait(300);
  await shot(app, "04-phone-390-done");
});

test("05 phone 390: Done after Show more", async () => {
  using app = await frame("team", 390, 844);
  await app.waitFor("id:project-chip-done", { timeout: 20_000 });
  await app.press("id:project-chip-done");
  await app.waitFor("id:project-column-done");
  await app.waitFor("id:project-more-done");
  await app.press("id:project-more-done");
  await app.waitFor("id:project-more-done", { state: "gone" });
  await app.wait(300);
  await shot(app, "05-phone-390-done-expanded");
});

test("06 Mac 1440: a project with Backlog and Next Sprint Planning", async () => {
  using app = await frame("long-todo", 1440, 900);
  await app.waitFor("id:project-column-in-progress", { timeout: 20_000 });
  await app.wait(300);
  await shot(app, "06-mac-1440-long-todo");
});

test("07 phone 390: chips over a long Status list", async () => {
  using app = await frame("long-todo", 390, 844);
  await app.waitFor("id:project-chips", { timeout: 20_000 });
  await app.waitFor("id:project-column-triage", { timeout: 20_000 }).catch(() => undefined);
  await app.wait(300);
  await shot(app, "07-phone-390-long-todo");
});

test("08 Mac 1440: To Do after Show more", async () => {
  using app = await frame("long-todo", 1440, 900);
  await app.waitFor("id:project-more-to-do", { timeout: 20_000 });
  await app.press("id:project-more-to-do");
  await app.waitFor("id:project-more-to-do", { state: "gone" });
  await app.wait(300);
  await shot(app, "08-mac-1440-to-do-expanded");
});

// Not assigned beside Mine (frames/board-unassigned): the saved choice "unassigned"; a build without it reads Team.
test("20 Mac 1280x800: Not assigned", async () => {
  using app = await frame("team", 1280, 800, { mineOnly: "unassigned", startFolders: {} });
  await app.waitFor("id:project-column-code-review", { timeout: 20_000 });
  await app.wait(400);
  await shot(app, "20-mac-unassigned");
});

test("21 phone 390x844: Not assigned", async () => {
  using app = await frame("team", 390, 844, { mineOnly: "unassigned", startFolders: {} });
  await app.waitFor("id:project-filter", { timeout: 20_000 });
  await app.wait(400);
  await shot(app, "21-phone-unassigned");
});
