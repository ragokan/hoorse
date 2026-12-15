// The Schedules: visible agents only, active before paused, today's runs and the session a run wrote into.
import { expect, test } from "nsh/test";
import type { AutomationInfo } from "../../../core/ext";
import type { DashboardAgent } from "../../dashboard/agents";
import { dueLabel, runResult, runSessionId, schedulesFor, scheduleWhen, todayRuns } from "../model";

const NOW = new Date(2026, 11, 16, 12, 0).getTime();
const HOUR = 3_600_000;
const agent = (name: string, folder: string, mainSessionId?: string): DashboardAgent => ({
  directory: folder,
  name,
  owner: "alex",
  sharedWith: [],
  ...(mainSessionId ? { mainSessionId } : {}),
  activity: { running: false, needsYou: 0, unread: 0 },
});
const schedule = (id: string, folder: string, extra: Partial<AutomationInfo>): AutomationInfo =>
  ({
    id,
    name: id,
    projectID: "p",
    directory: folder,
    trigger: { type: "cron", cron: "0 9 * * 1-5" },
    tz: "UTC",
    action: { type: "prompt", prompt: "Summarize", to: { session: "ses_" + folder.slice(1) } },
    status: "active",
    runCount: 1,
    time: { created: 0, updated: 0 },
    ...extra,
  }) as AutomationInfo;

const agents = [agent("Harbor", "/a/harbor", "ses_harbor"), agent("Lab", "/a/lab")];

test("only visible agents' schedules that have not ended, active soonest first, then paused by name", () => {
  const list = schedulesFor(
    [
      schedule("paused-b", "/a/lab", { status: "paused", name: "Beta" }),
      schedule("later", "/a/harbor", { nextDueAt: NOW + 5 * HOUR }),
      schedule("soon", "/a/lab", { nextDueAt: NOW + HOUR }),
      schedule("paused-a", "/a/harbor", { status: "paused", name: "Alpha" }),
      schedule("ended", "/a/harbor", { status: "done" }),
      schedule("hidden", "/a/secret", { nextDueAt: NOW }),
    ],
    agents,
  );
  expect(list.map((item) => item.id)).toEqual(["soon", "later", "paused-a", "paused-b"]);
});

test("today's runs are the visible agents' runs from today, most recent first", () => {
  const runs = todayRuns(
    [
      schedule("early", "/a/lab", { lastRunAt: NOW - 3 * HOUR }),
      schedule("late", "/a/harbor", { lastRunAt: NOW - HOUR }),
      schedule("yesterday", "/a/lab", { lastRunAt: NOW - 30 * HOUR }),
      schedule("hidden", "/a/secret", { lastRunAt: NOW - HOUR }),
    ],
    agents,
    NOW,
  );
  expect(runs.map((item) => item.id)).toEqual(["late", "early"]);
});

test("a run's session: its subagent, the prompt's target, or the agent's main conversation", () => {
  const harbor = agents[0];
  const prompted = schedule("s", "/a/harbor", {
    action: { type: "prompt", prompt: "x", to: { session: "ses_other" } } as AutomationInfo["action"],
  });
  expect(runSessionId(prompted, harbor)).toBe("ses_other");
  const subagent = schedule("sub", "/a/harbor", {
    action: { type: "prompt", prompt: "x", to: { subagent: "general" } } as AutomationInfo["action"],
    runCount: 2,
  });
  expect(runSessionId(subagent, harbor)).toBe("ses_sub_2");
  const shell = schedule("sh", "/a/harbor", { action: { type: "shell", command: "ls" } as AutomationInfo["action"] });
  expect(runSessionId(shell, harbor)).toBe("ses_harbor");
});

test("a run reads as its outcome, with the first line of its output", () => {
  expect(runResult(schedule("a", "/a/lab", { lastOutcome: "fired", lastOutput: "Two commits\nmore" }))).toBe(
    "Fired · Two commits",
  );
  expect(runResult(schedule("b", "/a/lab", { lastOutcome: "failed" }))).toBe("Failed");
  expect(runResult(schedule("c", "/a/lab", {}))).toBe("Ran");
});

test("next-run labels and a paused schedule's line", () => {
  expect(dueLabel(NOW - 1, NOW)).toBe("Due now");
  expect(dueLabel(NOW + 5 * 60_000, NOW)).toBe("in 5m");
  expect(dueLabel(NOW + 5 * HOUR, NOW)).toBe("in 5h");
  expect(
    scheduleWhen(schedule("p", "/a/lab", { status: "paused", trigger: { type: "every", every: "6 hours" } }), NOW),
  ).toBe("Every 6 hours");
  expect(scheduleWhen(schedule("n", "/a/lab", { nextDueAt: NOW + 5 * HOUR }), NOW)).toBe(
    "Weekdays at 09:00 UTC · in 5h",
  );
});
