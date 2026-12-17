// The question and permission cards' weights in the session stream (Mac, 15 / 15.5 / 15): the user's card read
// "some texts too bold, some too thin". Two weights carry the card: book (400) for what is read (tabs, option
// labels, descriptions, the hint, the permission's question) and medium (450) for its heading (the question, the
// permission's title) and its buttons, the primary too (the user: "also lighten Next"; its fill marks it). Sizes do not change.
//   nsh test src/features/session/dev/card-weights.test.tsx
import { type App, expect, open, test } from "nsh/test";

const ENTRY = "./Entry.tsx";

async function start(route: string, fixture: object = {}): Promise<App> {
  const app = await open(ENTRY, {
    platform: "macos",
    width: 1280,
    height: 900,
    colorScheme: "dark",
    storage: {
      "@hoorse:dev/session-route": route,
      "@hoorse:dev/session-fixture": JSON.stringify(fixture),
      "@hoorse:app-settings": JSON.stringify({ theme: "monokaiPro" }),
    },
  });
  await app.waitFor("id:session-header", { timeout: 20_000 });
  return app;
}

const weight = (app: App, selector: string) => app.spanStyle(selector).fontWeight;

test("the question card: the question 450, tabs, labels, descriptions and the hint 400, Dismiss and Next 450", async () => {
  using app = await start("ses_fx_question", { weightCard: true });
  await app.waitFor("id:question-form-card", { timeout: 20_000 });
  const hint = weight(app, "id:question-form-status >> text:/\\S/ >> nth=0");
  await app.press("text:As picked, thinner (Recommended)");
  await app.wait(200);
  const weights = {
    question: weight(app, "id:question-form-current-question >> text:/\\S/ >> nth=0"),
    activeTab: weight(app, "id:question-form-question-nav-1 >> text:/\\S/ >> nth=0"),
    tab: weight(app, "id:question-form-question-nav-2 >> text:/\\S/ >> nth=0"),
    chosenLabel: weight(app, "text:As picked, thinner (Recommended)"),
    label: weight(app, "text:Heavier, like the old icon"),
    chosenDescription: weight(app, "id:question-form-option-description >> nth=0 >> text:/\\S/ >> nth=0"),
    description: weight(app, "id:question-form-option-description >> nth=1 >> text:/\\S/ >> nth=0"),
    hint,
    dismiss: weight(app, "id:question-form-dismiss >> text:Dismiss"),
    next: weight(app, "id:question-form-primary-action >> text:/\\S/ >> nth=0"),
  };
  expect(weights).toEqual({
    question: 450,
    activeTab: 400,
    tab: 400,
    chosenLabel: 400,
    label: 400,
    chosenDescription: 400,
    description: 400,
    hint: 400,
    dismiss: 450,
    next: 450,
  });
  // Two weights across the card.
  expect([...new Set(Object.values(weights))].sort()).toEqual([400, 450]);
  // The labels read in the normal colour; the descriptions muted (the chosen one a step up on the accent fill).
  const foreground = app.spanStyle("text:Heavier, like the old icon").color;
  expect(app.spanStyle("text:As picked, thinner (Recommended)").color).toBe(foreground);
  expect(app.spanStyle("id:question-form-option-description >> nth=1 >> text:/\\S/ >> nth=0").color).not.toBe(foreground);
});

test("the permission card: its title 450 like the question, its question and hint 400, its buttons 450", async () => {
  using app = await start("ses_fx_permission");
  await app.waitFor("id:permission-request-card", { timeout: 20_000 });
  const card = "id:permission-request-card";
  expect({
    title: weight(app, `${card} >> text:Run shell command`),
    question: weight(app, `${card} >> text:Run the database migration against the local database?`),
    scope: weight(app, `${card} >> text:Allow always: psql *`),
    hint: weight(app, `${card} >> text:How would you like to proceed?`),
    deny: weight(app, `${card} >> text:Deny`),
    allowAlways: weight(app, `${card} >> text:/^Allow always$/`),
    accept: weight(app, `${card} >> text:Accept`),
  }).toEqual({ title: 450, question: 400, scope: 400, hint: 400, deny: 450, allowAlways: 450, accept: 450 });
});

// A primary button elsewhere keeps its bold (550): font-weight.test.tsx ("a button's label") and button-variants.test.tsx pin it.
