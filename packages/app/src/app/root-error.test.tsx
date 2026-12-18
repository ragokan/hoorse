// The root crash screen.
// A render throw shows "Hoorse ran into a problem." with the details and Reload.
//   nsh test src/app/root-error.test.tsx
import { expect, open, test } from "nsh/test";
import { formatCaughtValue } from "./root-error-details";

const ENTRY = "./testing/root-error-app.tsx";
const WINDOW = { platform: "macos" as const, width: 1200, height: 800 };

test("a render crash shows the problem screen with details and Reload recovers", async () => {
  using app = await open(ENTRY, WINDOW);
  await app.waitFor("text:Core generation 0");
  await app.press("id:crash-now");
  await app.waitFor("id:root-error-boundary");
  const texts = app.texts();
  expect(texts.some((t) => t.includes("Hoorse ran into a problem."))).toBe(true);
  expect(texts.some((t) => t.includes("probe crash"))).toBe(true);
  // The base line and the details' code follow the type scale's line heights (15 × 1.4 = 21; 15 × 1.6 = 24).
  const body = app.spanStyle("text:/Try again to reload/");
  expect([body.fontSize, body.lineHeight]).toEqual([15, 21]);
  const details = app.spanStyle("id:root-error-boundary-details >> text:/probe crash/");
  expect([details.fontSize, details.lineHeight]).toEqual([15, 24]);
  await app.press("id:root-error-boundary-reload");
  await app.waitFor("text:Core generation 1");
});

test("formatCaughtValue lays out an error's name, message, stack and cause", () => {
  const cause = new Error("root cause");
  const error = new Error("outer", { cause });
  const text = formatCaughtValue(error);
  expect(text).toContain("Message: outer");
  expect(text).toContain("Cause:");
  expect(text).toContain("root cause");
  // An AggregateError lists its errors; an error without a cause shows no Cause section.
  const aggregate = formatCaughtValue(new AggregateError([new Error("first inner")], "both failed"));
  expect(aggregate).toContain("Errors:");
  expect(aggregate).toContain("first inner");
  expect(aggregate).not.toContain("Cause:");
  expect(formatCaughtValue("plain")).toBe("plain");
  expect(formatCaughtValue(null)).toBe("null");
});
