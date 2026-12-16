// Pure Dashboard derivations: Coming up order, today's runs (local day), due labels.
import { expect, test } from "nsh/test";
import type { AutomationInfo } from "../../../core/ext";
import { comingUp, dueLabel, todayRuns } from "../model";

function automation(id: string, extra: Partial<AutomationInfo>): AutomationInfo {
  return {
    id,
    name: id,
    projectID: "p",
    directory: "/a",
    trigger: { type: "every", every: "1 hour" },
    tz: "UTC",
    action: { type: "code", code: "1" },
    status: "active",
    runCount: 0,
    time: { created: 0, updated: 0 },
    ...extra,
  } as AutomationInfo;
}

test("comingUp keeps active automations with a next run, soonest first", () => {
  const now = 1_000_000;
  const rows = [
    automation("late", { nextDueAt: now + 900_000 }),
    automation("paused", { status: "paused", nextDueAt: now + 1 }),
    automation("done", { status: "done", nextDueAt: now + 2 }),
    automation("no-due", {}),
    automation("soon", { nextDueAt: now + 60_000 }),
  ];
  expect(comingUp(rows).map((row) => row.id)).toEqual(["soon", "late"]);
});

test("todayRuns keeps runs from the same local calendar day, newest first", () => {
  const now = new Date(2026, 11, 15, 14, 30).getTime();
  const rows = [
    automation("morning", { lastRunAt: new Date(2026, 11, 15, 8, 0).getTime() }),
    automation("yesterday", { lastRunAt: new Date(2026, 11, 14, 23, 59).getTime() }),
    automation("noon", { lastRunAt: new Date(2026, 11, 15, 12, 0).getTime() }),
    automation("never", {}),
  ];
  expect(todayRuns(rows, now).map((row) => row.id)).toEqual(["noon", "morning"]);
});

test("dueLabel rounds to the next unit", () => {
  const now = 1_000_000;
  expect(dueLabel(now - 1, now)).toBe("Due now");
  expect(dueLabel(now + 30_000, now)).toBe("in 1m");
  expect(dueLabel(now + 5 * 60_000, now)).toBe("in 5m");
  expect(dueLabel(now + 5 * 3_600_000, now)).toBe("in 5h");
  expect(dueLabel(now + 3 * 86_400_000, now)).toBe("in 3d");
});
