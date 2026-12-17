// The default weights reach every kind of text: the page's plain text, UiText, Markdown (body, bold, heading,
// inline code), code and the Editor. The DiffView draws nothing headless: `weights.surfaces.test.ts` reads its classes.
//   nsh test src/ui/design/weights.app.test.tsx
import { type App, expect, open, test } from "nsh/test";
import { APP_SETTINGS_KEY } from "../appearance/settings";

const ENTRY = "./dev/WeightsEntry.tsx";

async function page(storage: Record<string, string> = {}): Promise<App> {
  const app = await open(ENTRY, { platform: "macos", width: 900, height: 900, storage });
  await app.waitFor("text:Plain page text");
  return app;
}

const weightOf = (app: App, selector: string) => app.spanStyle(selector).fontWeight;

test("the default weights: text draws 50 lighter, Markdown bold and headings draw 550, and code keeps its 400 and 600", async () => {
  const app = await page();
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
    plain: 350,
    normal: 300,
    medium: 450,
    bold: 550,
    mono: 400,
    monoBold: 600,
    heading: 550,
    strong: 550,
    inlineCode: 400,
    editor: 400,
  });
  app.dispose();
});

test("an old saved Font weight offset is ignored: the default weights stay the same", async () => {
  const app = await page({ [APP_SETTINGS_KEY]: JSON.stringify({ fontWeightOffset: -100 }) });
  expect(weightOf(app, "text:Plain page text")).toBe(350);
  expect(weightOf(app, "text:Normal text")).toBe(300);
  expect(weightOf(app, "text:Medium text")).toBe(450);
  expect(weightOf(app, "text:Bold text")).toBe(550);
  expect(weightOf(app, "text:inline code >> nth=0")).toBe(400);
  expect(weightOf(app, "text:Mono bold text")).toBe(600);
  app.dispose();
});

test("a phone draws the text tokens 50 heavier (400 … 600) and code unchanged at 400 and 600", async () => {
  const app = await open(ENTRY, { platform: "android", width: 412, height: 915 });
  await app.waitFor("text:Plain page text");
  expect({
    plain: weightOf(app, "text:Plain page text"),
    normal: weightOf(app, "text:Normal text"),
    medium: weightOf(app, "text:Medium text"),
    bold: weightOf(app, "text:Bold text"),
    heading: weightOf(app, "text:Heading text >> nth=0"),
    strong: weightOf(app, "text:strong text >> nth=0"),
    mono: weightOf(app, "text:Mono text"),
    monoBold: weightOf(app, "text:Mono bold text"),
    inlineCode: weightOf(app, "text:inline code >> nth=0"),
    editor: weightOf(app, "text:const edited"),
  }).toEqual({
    plain: 400,
    normal: 350,
    medium: 500,
    bold: 600,
    heading: 600,
    strong: 600,
    mono: 400,
    monoBold: 600,
    inlineCode: 400,
    editor: 400,
  });
  app.dispose();
});
