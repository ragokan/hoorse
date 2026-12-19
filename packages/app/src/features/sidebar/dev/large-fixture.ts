// A fixture with 500+ sessions for the virtualized list: the local fixture plus 320 idle sessions
// in Aurora, 120 in harbor-api and 80 done ones in Signal Lab (behind its "Show more"). The idle
// ones went quiet 6 to 11 hours ago, inside the day after which idle reads as done
// (IDLE_DONE_AFTER_MS), so every one is an active root and lists without "Show more".
//   Storage "@hoorse:dev/sidebar-scenario" = "large" (dev/Entry.tsx)
import { buildFixture, FOLDERS, type FixtureSnapshot } from "../../../core/fixtures";

export const LARGE_COUNTS = { aurora: 320, harbor: 120, labDone: 80 } as const;

/** The id of the `index`-th (0-based) added session of `group`. */
export const largeSessionId = (group: keyof typeof LARGE_COUNTS, index: number) =>
  `ses_fx_${group}_${String(index).padStart(3, "0")}`;

export function buildLargeFixture(now = Date.now(), counts: Record<keyof typeof LARGE_COUNTS, number> = LARGE_COUNTS): FixtureSnapshot {
  const data = buildFixture(now);
  const idle = data.sessions.find((session) => session.id === "ses_fx_idle");
  const done = data.sessions.find((session) => session.id === "ses_fx_done");
  const stay = data.done.find((entry) => entry.sessionID === "ses_fx_done")?.stay ?? 0;
  const harbor = data.sessions.find((session) => session.location.directory === FOLDERS.harbor);
  if (!idle || !done || !harbor) throw new Error("buildLargeFixture: the base fixture changed");
  const add = (group: keyof typeof LARGE_COUNTS, template: typeof idle, title: string, directory: string, projectID: string) => {
    for (let i = 0; i < counts[group]; i++) {
      // Newest first by index; the done ones are days old (done by age).
      const at = now - (group === "labDone" ? 4 * 24 : 6) * 3_600_000 - (i + 1) * 60_000;
      data.sessions.push({
        ...template,
        id: largeSessionId(group, i),
        projectID,
        title: `${title} ${String(i + 1).padStart(3, "0")}`,
        location: { directory },
        time: { created: at, updated: at, busy: at, idle: at, viewed: at },
      });
      if (group === "labDone") data.done.push({ sessionID: largeSessionId(group, i), stay });
    }
  };
  add("aurora", idle, "Aurora task", FOLDERS.aurora, idle.projectID);
  add("harbor", { ...idle, outcome: "succeeded" }, "Harbor task", FOLDERS.harbor, harbor.projectID);
  add("labDone", done, "Lab experiment", done.location.directory, done.projectID);
  return data;
}