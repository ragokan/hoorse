// The Inbox's inputs from one host: the daemon's visible agents and the host's pending permissions and questions.
import type { HostStore } from "../../core";
import { trustmeAgents } from "../agents/store";
import { needsYouTotal } from "../dashboard/model";
import { inboxItems, type InboxItem, type InboxSource } from "./model";

export function inboxSource(host: HostStore): InboxSource {
  return {
    agents: trustmeAgents(host).data() ?? [],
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
 * The Dashboard badge: the questions and approvals waiting on the person, as the daemon counts them per agent, the count
 * the Dashboard's cards show (dashboard/model.ts), so the two never disagree. Read it inside JSX or an effect so it
 * tracks the host's changes; the agents come from `trustmeAgents(host)`, which the caller keeps retained.
 */
export function needsYouCount(host: HostStore): number {
  return needsYouTotal(trustmeAgents(host).data() ?? []);
}
