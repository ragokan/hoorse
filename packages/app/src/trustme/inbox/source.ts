// The Inbox's inputs from one host: the daemon's visible agents and the host's pending permissions and questions.
import type { HostStore } from "../../core";
import { dashboardAgents } from "../dashboard/store";
import { inboxItems, type InboxItem, type InboxSource } from "./model";

export function inboxSource(host: HostStore): InboxSource {
  return {
    agents: dashboardAgents(host).data() ?? [],
    permissions: host.allPermissions(),
    forms: host.sessions().flatMap((session) => host.sessionForms(session.id)),
    folderOf: (sessionID) => host.session(sessionID)?.location.directory,
  };
}

/** The Inbox's items for a host, read in the caller's tracked scope. */
export function hostInboxItems(host: HostStore): InboxItem[] {
  return inboxItems(inboxSource(host));
}

/**
 * The Dashboard badge: the open items in the Inbox. Read it inside JSX or an effect so it tracks the host's changes;
 * the agents come from `dashboardAgents(host)`, which the caller keeps retained while the badge shows.
 */
export function needsYouCount(host: HostStore): number {
  return hostInboxItems(host).length;
}
