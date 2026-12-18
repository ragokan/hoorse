// The Schedules screen's entry point (the Dashboard's "All schedules").
import { showDashboardView } from "../dashboard/view";

export function openSchedules(): void {
  showDashboardView("schedules");
}
