// The compact flag (form-factor.ts isCompact): below 600 pt, and its readers run only when the class changes, not on
// every width step a resize drag makes. Headless: nsh test src/app/platform/form-factor.test.tsx
import { type App, expect, open, test } from "nsh/test";

const WINDOW = { platform: "macos" as const, width: 900, height: 700 };

function readRuns(app: App): number {
  const text = app.texts().find((line) => line.startsWith("runs:"));
  return Number(text?.slice("runs:".length));
}

test("isCompact flips at 600 pt, and its readers run only on a flip", async () => {
  const app = await open("../testing/form-factor-app.tsx", WINDOW);
  await app.waitFor("id:form-factor");
  expect(app.texts()).toContain("compact:false");
  const start = readRuns(app);

  for (const width of [880, 860, 840, 820, 800, 780, 760, 740, 720, 700]) await app.setViewport(width, 700);
  expect(readRuns(app)).toBe(start);

  await app.setViewport(599, 700);
  expect(app.texts()).toContain("compact:true");
  expect(readRuns(app)).toBe(start + 1);

  for (const width of [580, 560, 520, 480, 420, 390]) await app.setViewport(width, 700);
  expect(readRuns(app)).toBe(start + 1);

  await app.setViewport(600, 700);
  expect(app.texts()).toContain("compact:false");
  expect(readRuns(app)).toBe(start + 2);
  app.dispose();
});
