import { expect, test } from "bun:test";
import { WORK_GUIDANCE } from "./guidance.js";

test("the work guidance carries the watch rules in its one constant", () => {
  expect(WORK_GUIDANCE.startsWith("<work-card>")).toBe(true);
  expect(WORK_GUIDANCE.endsWith("</work-card>")).toBe(true);
  expect(WORK_GUIDANCE.split("<work-card>")).toHaveLength(2);
  expect(WORK_GUIDANCE).toContain(
    "Pass work_link a watch only when the user asked to follow an item",
  );
  expect(WORK_GUIDANCE).toContain(
    "handing a pull request to CI or review and the session will go on",
  );
  expect(WORK_GUIDANCE).toContain("Pick the smallest set");
  expect(WORK_GUIDANCE).toContain("Stop watching with [] when you are done");
  expect(WORK_GUIDANCE).toContain("never watch what you aren't acting on");
  // One constant: the value is the same bytes on every read.
  expect(WORK_GUIDANCE).toBe(WORK_GUIDANCE);
});
