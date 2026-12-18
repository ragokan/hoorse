// Which view the Dashboard route shows: the home page, the full Inbox or the Schedules screen. The views are not routes
// (routes.ts is shared with Hoorse): openInbox() and openSchedules() pick one and open the Dashboard route.
import { signal } from "nsh";
import { navigate, route } from "../../app";

export type DashboardView = "home" | "inbox" | "schedules";

export const dashboardView = signal<DashboardView>("home");
let requested: DashboardView | null = null;

/** Shows a view: on the Dashboard route now, or as the route opens (the screen takes it on mount). */
export function showDashboardView(view: DashboardView): void {
  if (route().kind === "dashboard") {
    dashboardView.set(view);
    return;
  }
  requested = view;
  navigate({ kind: "dashboard" });
}

/** The view a freshly mounted Dashboard starts in: the one asked for, else the home page. */
export function takeRequestedView(): DashboardView {
  const view = requested ?? "home";
  requested = null;
  return view;
}
