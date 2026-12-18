// Screens of the Board's item page over the fake Board source, drawn headless in Chrome:
//   nsh test --target web src/features/board/dev/item.screens.test.tsx
// Saved to artifacts/board-item/.
import { type App, open, test } from "nsh/test";

const KEY = "@hoorse:dev/board-item";
const AURORA = "northwind/aurora";
let drawn = true;

async function frame(config: Record<string, unknown>, width: number, height: number, ready = "id:board-item-content", settings: Record<string, unknown> = {}): Promise<App> {
  const app = await open("./ItemEntry.tsx", {
    platform: "macos",
    width,
    height,
    storage: {
      [KEY]: JSON.stringify({ ref: `${AURORA}#691`, presentation: "page", debug: false, ...config }),
      "@hoorse:app-settings": JSON.stringify(settings),
    },
  });
  await app.waitFor(ready, { timeout: 20_000 });
  await app.wait(400);
  return app;
}

async function shot(app: App, name: string) {
  if (!drawn) return;
  try {
    await app.screenshot("artifacts/board-item/" + name + ".png");
  } catch (error) {
    if (!/real platform/.test(String(error))) throw error;
    drawn = false;
  }
}

test("01 issue #691 at 1440 and 1360", async () => {
  using wide = await frame({}, 1440, 860);
  await shot(wide, "01-issue-691-1440");
  using mac = await frame({}, 1360, 820);
  await shot(mac, "02-issue-691-1360");
});

test("03 the checks unfolded", async () => {
  using app = await frame({}, 1440, 860);
  await app.press("id:board-checks-fold");
  await app.waitFor("id:board-check-preview");
  await shot(app, "03-issue-691-checks-unfolded");
});

test("04 pull request #702 with two sessions", async () => {
  using app = await frame({ ref: `${AURORA}#702`, second: true }, 1440, 860);
  await shot(app, "04-pr-702-1440");
});

test("05 a narrow page stacks the cards under the title", async () => {
  using app = await frame({}, 700, 860);
  await shot(app, "05-issue-691-stacked-700");
});

test("06 an issue with a cut thread and no session", async () => {
  using app = await frame({ ref: `${AURORA}#388` }, 1440, 860);
  await shot(app, "06-issue-388-cut-thread");
});

test("07 an older host and a signed-out gh", async () => {
  using old = await frame({ outdated: true }, 1440, 560, "id:board-item-note");
  await shot(old, "07-outdated-host");
  using out = await frame({ gh: "signed-out" }, 1440, 560, "id:board-item-note");
  await shot(out, "07b-gh-signed-out");
});

test("08 the phone sheet at 65 % and at 92 %", async () => {
  for (const [ref, name] of [
    [`${AURORA}#691`, "691"],
    [`${AURORA}#702`, "702"],
  ] as const) {
    using app = await frame({ ref, presentation: "sheet", second: name === "702" }, 390, 844, "id:board-item-sheet-content");
    await shot(app, `08-sheet-${name}-65`);
    await app.drag("label:Bottom sheet handle", { x: 0, y: -250 });
    await app.wait(600);
    await shot(app, `09-sheet-${name}-92`);
  }
});

test("10 the text column at the chat's width: 1440, 1000, Wide at 1800 and the phone sheet", async () => {
  using wide = await frame({}, 1440, 860);
  await shot(wide, "10-width-issue-691-1440");
  using mid = await frame({}, 1000, 760);
  await shot(mid, "11-width-issue-691-1000");
  using wider = await frame({}, 1800, 900, "id:board-item-content", { chatWidth: "wide" });
  await shot(wider, "12-width-issue-691-1800-wide");
  using phone = await frame({ presentation: "sheet" }, 390, 844, "id:board-item-sheet-content");
  await shot(phone, "13-width-sheet-691-390");
});
