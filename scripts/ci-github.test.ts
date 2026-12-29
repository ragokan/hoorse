import { expect, test } from "bun:test";
import { covered, type CheckRun } from "./ci-github";

const run = (
  name: string,
  conclusion: string | null = "success",
  status = "completed",
): CheckRun => ({
  name,
  status,
  conclusion,
  html_url: `https://example.test/${encodeURIComponent(name)}`,
});
const plugin = [run("oc-plugin tests (1/2)"), run("oc-plugin tests (2/2)")];
const app = [
  run("App check + build"),
  run("App native harness"),
  ...[1, 2, 3, 4, 5].map((i) => run(`App headless sweep (${i}/5)`)),
];

test("a GitHub job whose every shard is green covers the gate jobs that run its tests", () => {
  expect([...covered(plugin).keys()]).toEqual(["plugin-units", "plugin-e2e"]);
  expect([...covered([...plugin, ...app]).keys()]).toEqual(["plugin-units", "plugin-e2e", "app"]);
  expect([...covered([run("oc-plugin checks and tests")]).keys()]).toEqual([
    "plugin-units",
    "plugin-e2e",
  ]);
});

test("a missing shard, a red or skipped or unfinished run covers nothing", () => {
  expect(covered([plugin[0]]).size).toBe(0);
  expect(covered([plugin[0], run("oc-plugin tests (2/2)", "failure")]).size).toBe(0);
  expect(covered([plugin[0], run("oc-plugin tests (2/2)", "skipped")]).size).toBe(0);
  expect(covered([plugin[0], run("oc-plugin tests (2/2)", null, "in_progress")]).size).toBe(0);
  expect(covered([]).size).toBe(0);
});

test("the app is covered only when its check, its harness and every sweep shard are green", () => {
  expect(covered(app.slice(0, -1)).size).toBe(0);
  expect(covered(app.slice(1)).size).toBe(0);
  expect(covered(app.filter((each) => each.name !== "App native harness")).size).toBe(0);
  expect(covered([...app.slice(0, -1), run("App headless sweep (5/5)", "cancelled")]).size).toBe(0);
});
