// The Inbox's inputs from one host: the daemon's visible agents and the host's pending permissions and questions.
import type { HostStore } from "../../core";
import { trustmeAgents } from "../agents/store";
import { trustmeRequests } from "../requests/store";
import { inboxItems, type InboxItem } from "./model";

/** The Inbox's items for a host, read in the caller's tracked scope: the Dashboard's list and the sidebar's badge and lines. */
export function hostInboxItems(host: HostStore): InboxItem[] {
  return inboxItems({
    agents: trustmeAgents(host).data() ?? [],
    permissions: trustmeRequests(host).pending(),
    forms: host.sessions().flatMap((session) => host.sessionForms(session.id)),
    folderOf: (sessionID) => host.session(sessionID)?.location.directory,
  });
}
