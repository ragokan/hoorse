// The Font weight offset reaches every kind of text: the page's plain text, UiText, Markdown (body, bold, heading,
// inline code), code and the Editor. The DiffView draws nothing headless: `weights.surfaces.test.ts` reads its classes.
//   nsh test src/ui/design/weights.app.test.tsx
import { type App, expect, open, test } from "nsh/test";
import { APP_SETTINGS_KEY } from "../appearance/settings";

const ENTRY = "./dev/WeightsEntry.tsx";
const OFFSETS = [-100, -50, 0, 50, 100] as const;

async function page(offset: number): Promise<App> {
  const app = await open(ENTRY, {
    platform: "macos",
    width: 900,
    height: 900,
    storage: offset === 0 ? {} : { [APP_SETTINGS_KEY]: JSON.stringify({ fontWeightOffset: offset }) },
  });
  await app.waitFor("text:Plain page text");
  return app;
}

const weightOf = (app: App, selector: string) => app.spanStyle(selector).fontWeight;
const clamp = (n: number) => Math.min(600, Math.max(300, n));

for (const offset of OFFSETS) {
  test(`offset ${offset}: UI text, content, Markdown and code move by the offset`, async () => {
    const app = await page(offset);
    const got = {
      plain: weightOf(app, "text:Plain page text"),
      normal: weightOf(app, "text:Normal text"),
      medium: weightOf(app, "text:Medium text"),
      bold: weightOf(app, "text:Bold text"),
      mono: weightOf(app, "text:Mono text"),
      monoBold: weightOf(app, "text:Mono bold text"),
      heading: weightOf(app, "text:Heading text >> nth=0"),
      strong: weightOf(app, "text:strong text >> nth=0"),
      inlineCode: weightOf(app, "text:inline code >> nth=0"),
      editor: weightOf(app, "text:const edited"),
    };
    expect(got).toEqual({
      plain: clamp(400 + offset),
      normal: clamp(350 + offset),
      medium: clamp(500 + offset),
      bold: clamp(600 + offset),
      mono: clamp(400 + offset),
      monoBold: clamp(600 + offset),
      heading: clamp(600 + offset),
      strong: clamp(600 + offset),
      inlineCode: clamp(400 + offset),
      editor: clamp(400 + offset),
    });
    app.dispose();
  });
}

test("at offset 0 every text draws the weight it drew before the setting existed", async () => {
  const app = await page(0);
  expect(weightOf(app, "text:Plain page text")).toBe(400);
  expect(weightOf(app, "text:Normal text")).toBe(350);
  expect(weightOf(app, "text:Mono bold text")).toBe(600);
  app.dispose();
});
