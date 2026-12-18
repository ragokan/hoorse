// Frames of the Board ↔ Work flow over the fake Board source, drawn headless in Chrome (flow.test.tsx asserts it):
//   nsh test --target web src/features/board/dev/flow.screens.test.tsx
// Saved to artifacts/board-flow/.
import { type App, open, test } from "nsh/test";

const ENTRY = "./Entry.tsx";
const REF = "northwind/aurora#387";
let drawn = true;

function at(route: object, width: number, height: number, compact = false) {
  // No `platform` for the phone width on the web target: the compact layout follows the width.
  return {
    ...(compact ? {} : { platform: "macos" as const }),
    width,
    height,
    colorScheme: "dark" as const,
    storage: { "@hoorse:app/last-route": JSON.stringify(route), "@hoorse:dev/board": "{}" },
  };
}

async function shot(app: App, name: string) {
  if (!drawn) return;
  try {
    await app.screenshot("artifacts/board-flow/" + name + ".png");
  } catch (error) {
    if (!/real platform/.test(String(error))) throw error;
    drawn = false;
  }
}

async function start(app: App): Promise<void> {
  await app.waitFor("id:board-item-more", { timeout: 20_000 });
  await app.press("id:board-item-more");
  await app.waitFor("id:board-start-here", { timeout: 20_000 });
}

async function flow(width: number, height: number, prefix: string): Promise<void> {
  using app = await open(ENTRY, at({ kind: "board" }, width, height));
  await app.waitFor(`id:project-card-${REF}`, { timeout: 20_000 });
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 20_000 });
  await app.wait(400);
  await shot(app, `${prefix}-1-board`);
  await app.press(`id:project-card-${REF}`);
  await app.waitFor("id:board-item-page");
  await app.wait(400);
  await shot(app, `${prefix}-2-item-page`);
  await start(app);
  await app.wait(300);
  await shot(app, `${prefix}-3-item-menu`);
  await app.press("id:board-start-here");
  await app.waitFor("id:route-session", { timeout: 20_000 });
  await app.waitFor(`id:work-link-${REF}`, { timeout: 20_000 });
  await app.wait(500);
  await shot(app, `${prefix}-4-session-work-card`);
  await app.press(`id:work-link-${REF}`);
  await app.waitFor("id:work-link-board");
  await app.wait(300);
  await shot(app, `${prefix}-5-work-link-board`);
  await app.press("id:work-link-board");
  await app.waitFor("id:board-sessions", { timeout: 20_000 });
  await app.wait(400);
  await shot(app, `${prefix}-6-item-page-lists-session`);
}

// At 1440 with the sidebar open the content is under 1196 pt, so the Work card is its 240 pt column (workCardWidth).
test("Mac 1440: Board → item → Start session → Work card link → Board link → item page with the session", async () => {
  await flow(1440, 900, "mac-1440");
});

test("phone 390: the Board, the item sheet and its menu sheet", async () => {
  using app = await open(ENTRY, at({ kind: "board" }, 390, 844, true));
  await app.waitFor(`id:project-card-${REF}`, { timeout: 20_000 });
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 20_000 });
  await app.wait(400);
  await shot(app, "phone-390-1-board");
  await app.press(`id:project-card-${REF}`);
  await app.waitFor("id:board-item-sheet", { timeout: 20_000 });
  await app.wait(500);
  await shot(app, "phone-390-2-item-sheet");
  await start(app);
  await app.wait(500);
  await shot(app, "phone-390-3-menu-sheet");
});