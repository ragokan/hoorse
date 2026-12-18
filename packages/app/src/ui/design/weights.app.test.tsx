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

test("the default weights: text draws 50 lighter, Markdown strong draws 500, headings draw 550, and code keeps its 400 and 600", async () => {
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
    strong: 500,
    inlineCode: 400,
    editor: 400,
  });
  app.dispose();
});

test("the retired fontWeightOffset key is ignored: the default weights stay the same", async () => {
  const app = await page({ [APP_SETTINGS_KEY]: JSON.stringify({ fontWeightOffset: -100 }) });
  expect(weightOf(app, "text:Plain page text")).toBe(350);
  expect(weightOf(app, "text:Normal text")).toBe(300);
  expect(weightOf(app, "text:Medium text")).toBe(450);
  expect(weightOf(app, "text:Bold text")).toBe(550);
  expect(weightOf(app, "text:inline code >> nth=0")).toBe(400);
  expect(weightOf(app, "text:Mono bold text")).toBe(600);
  app.dispose();
});

for (const [offset, tokens] of [
  [-100, { plain: 250, normal: 200, medium: 350, bold: 450, heading: 450, strong: 400 }],
  [-50, { plain: 300, normal: 250, medium: 400, bold: 500, heading: 500, strong: 450 }],
  [50, { plain: 400, normal: 350, medium: 500, bold: 600, heading: 600, strong: 550 }],
  [100, { plain: 450, normal: 400, medium: 550, bold: 650, heading: 650, strong: 600 }],
] as const) {
  test(`Font weight ${offset > 0 ? "+" : ""}${offset} moves text and Markdown, never inline code, code or the Editor`, async () => {
    const app = await page({ [APP_SETTINGS_KEY]: JSON.stringify({ textWeightOffset: offset }) });
    expect({
      plain: weightOf(app, "text:Plain page text"),
      normal: weightOf(app, "text:Normal text"),
      medium: weightOf(app, "text:Medium text"),
      bold: weightOf(app, "text:Bold text"),
      heading: weightOf(app, "text:Heading text >> nth=0"),
      strong: weightOf(app, "text:strong text >> nth=0"),
      inlineCode: weightOf(app, "text:inline code >> nth=0"),
      mono: weightOf(app, "text:Mono text"),
      monoBold: weightOf(app, "text:Mono bold text"),
      editor: weightOf(app, "text:const edited"),
    }).toEqual({ ...tokens, inlineCode: 400, mono: 400, monoBold: 600, editor: 400 });
    app.dispose();
  });
}

test("a phone uses the same built-ins as the Mac, and +50 draws 400 … 600 with code unchanged", async () => {
  const plain = await open(ENTRY, { platform: "android", width: 412, height: 915 });
  await plain.waitFor("text:Plain page text");
  expect({
    plain: weightOf(plain, "text:Plain page text"),
    normal: weightOf(plain, "text:Normal text"),
    medium: weightOf(plain, "text:Medium text"),
    bold: weightOf(plain, "text:Bold text"),
    heading: weightOf(plain, "text:Heading text >> nth=0"),
    strong: weightOf(plain, "text:strong text >> nth=0"),
    mono: weightOf(plain, "text:Mono text"),
    monoBold: weightOf(plain, "text:Mono bold text"),
    inlineCode: weightOf(plain, "text:inline code >> nth=0"),
    editor: weightOf(plain, "text:const edited"),
  }).toEqual({ plain: 350, normal: 300, medium: 450, bold: 550, heading: 550, strong: 500, mono: 400, monoBold: 600, inlineCode: 400, editor: 400 });
  plain.dispose();
  const plus = await open(ENTRY, {
    platform: "android",
    width: 412,
    height: 915,
    storage: { [APP_SETTINGS_KEY]: JSON.stringify({ textWeightOffset: 50 }) },
  });
  await plus.waitFor("text:Plain page text");
  expect({
    plain: weightOf(plus, "text:Plain page text"),
    normal: weightOf(plus, "text:Normal text"),
    medium: weightOf(plus, "text:Medium text"),
    bold: weightOf(plus, "text:Bold text"),
    heading: weightOf(plus, "text:Heading text >> nth=0"),
    strong: weightOf(plus, "text:strong text >> nth=0"),
    mono: weightOf(plus, "text:Mono text"),
    monoBold: weightOf(plus, "text:Mono bold text"),
    inlineCode: weightOf(plus, "text:inline code >> nth=0"),
    editor: weightOf(plus, "text:const edited"),
  }).toEqual({ plain: 400, normal: 350, medium: 500, bold: 600, heading: 600, strong: 550, mono: 400, monoBold: 600, inlineCode: 400, editor: 400 });
  plus.dispose();
});
