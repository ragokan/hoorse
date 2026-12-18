// The Work card's row text takes the chat's reading weight: book (400) at Font weight 0 in every placement
// (Mac column, popover, side-panel tab and phone sheet), and +50 lifts it to 450. The section heading stays
// medium (450 at 0; 500 at +50), a mono branch name keeps code's 400 at both offsets, and a row tooltip keeps
// normal 300.
//   nsh test src/features/work/dev/weights.test.tsx
import { type App, expect, open, test } from "nsh/test";

const KEY = "@hoorse:dev/work-card";
const SETTINGS_KEY = "@hoorse:app-settings";

async function card(session: string, variant: string, offset: number, platform: "macos" | "android", width: number, height: number): Promise<App> {
  const app = await open("./Entry.tsx", {
    platform,
    width,
    height,
    storage: {
      [KEY]: JSON.stringify({ session, variant }),
      [SETTINGS_KEY]: JSON.stringify({ textWeightOffset: offset }),
    },
  });
  await app.waitFor("id:work-card", { timeout: 20_000 });
  await app.waitFor("text:Run gh pr review 679");
  return app;
}

const weight = (app: App, selector: string) => app.spanStyle(selector).fontWeight;

for (const [variant, platform, width, height] of [
  ["column", "macos", 1280, 720],
  ["popover", "macos", 1280, 720],
  ["tab", "macos", 1280, 720],
  ["sheet", "android", 390, 844],
] as const) {
  test(`${variant}: a row title draws book 400 at Font weight 0, the heading medium 450, and +50 lifts the title to 450`, async () => {
    {
      using app = await card("card", variant, 0, platform, width, height);
      expect(weight(app, "text:Run gh pr review 679")).toBe(400);
      expect(weight(app, "text:Attention")).toBe(450);
    }
    {
      using app = await card("card", variant, 50, platform, width, height);
      expect(weight(app, "text:Run gh pr review 679")).toBe(450);
      expect(weight(app, "text:Attention")).toBe(500);
    }
  });
}

test("a mono branch name keeps code's weight 400 at Font weight 0 and +50", async () => {
  for (const offset of [0, 50]) {
    using app = await open("./Entry.tsx", {
      platform: "macos",
      width: 1280,
      height: 720,
      storage: {
        [KEY]: JSON.stringify({ session: "tree", variant: "column" }),
        [SETTINGS_KEY]: JSON.stringify({ textWeightOffset: offset }),
      },
    });
    await app.waitFor("id:work-card", { timeout: 20_000 });
    await app.waitFor("id:work-tree-branch");
    expect([offset, weight(app, "id:work-tree-branch >> text:background-pill")]).toEqual([offset, 400]);
  }
});

test("a row tooltip keeps normal 300, not the rows' book 400", async () => {
  using app = await open("./Entry.tsx", {
    platform: "macos",
    width: 1280,
    height: 720,
    storage: { [KEY]: JSON.stringify({ session: "clip", variant: "column" }) },
  });
  await app.waitFor("id:work-card", { timeout: 20_000 });
  await app.waitFor("id:work-link-rendair/rendair#690");
  await app.hover("id:work-link-rendair/rendair#690");
  await app.waitFor("id:work-link-tip-rendair/rendair#690");
  expect(weight(app, "id:work-link-tip-rendair/rendair#690 >> text:A long linked issue title that needs its own line in the Work card")).toBe(300);
});
