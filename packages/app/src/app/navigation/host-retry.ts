// Retrying a host as a route that needs it comes into focus, on the session, new-session and folder
// routes. The retry does nothing while the host is connected or the app is hidden, and otherwise
// connects now with the backoff restarted. Installed once by the window's content
// (window/AppWindow.tsx WindowContent).
import { effect, untracked } from "nsh";
import { shellHosts } from "../hosts";
import { appVisible } from "../window/activity";
import { route } from "./router";
import type { Route, RouteKind } from "./routes";

/** The routes whose focus retries their host. */
export const HOST_RETRY_ROUTE_KINDS: ReadonlySet<RouteKind> = new Set(["session", "new", "folder"]);

/**
 * Retries the route's host when the route is one of `HOST_RETRY_ROUTE_KINDS`, the app is visible and
 * the host is offline or failed (`ShellHosts.connection`, `retryHost`). A host that is connected,
 * connecting or not started is left alone. Returns whether it retried.
 */
export function retryRouteHost(r: Route): boolean {
  if (!HOST_RETRY_ROUTE_KINDS.has(r.kind) || !("hostId" in r) || !r.hostId) return false;
  const hostId = r.hostId;
  const hosts = shellHosts();
  if (!hosts.retryHost || !untracked(appVisible)) return false;
  const status = untracked(() => hosts.connection?.(hostId)?.status);
  if (status !== "offline" && status !== "error") return false;
  hosts.retryHost(hostId);
  return true;
}

/** Retries each route's host as the route comes into focus (`retryRouteHost`). Installed once. */
export function retryHostsOnRouteFocus(): void {
  effect(() => {
    const current = route();
    untracked(() => retryRouteHost(current));
  });
}
