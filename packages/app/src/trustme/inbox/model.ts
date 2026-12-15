// The Inbox: what waits for the caller across their visible agents. Pure: the host's pending permissions and questions,
// the folder each session belongs to, and the agents the daemon lists for the caller (`trustme.agents.list` already omits
// the agents they can't see, so nothing here widens visibility).
import type { FormInfo, PermissionRequest } from "../../core";
import { sameFolder, type DashboardAgent } from "../dashboard/agents";

type Notice = Extract<InboxItem, { kind: "notice" }>;

export type InboxItem =
  /** An OpenCode permission request: answered inline with the Hoorse permission card. */
  | { kind: "approval"; key: string; agent: DashboardAgent; request: PermissionRequest }
  /** A question the agent asked: answered inline with the Hoorse question form. */
  | { kind: "question"; key: string; agent: DashboardAgent; form: FormInfo }
  /** A finished turn nobody has read yet ("Ready to review"); Mark read clears it on the daemon. */
  | { kind: "notice"; key: string; agent: DashboardAgent; time: number; text: string };

export interface InboxSource {
  /** The agents the caller can see. */
  agents: readonly DashboardAgent[];
  /** Every pending permission request the host holds. */
  permissions: readonly PermissionRequest[];
  /** Every pending question the host holds (folder-wide questions match no agent and drop out). */
  forms: readonly FormInfo[];
  /** The folder a session belongs to, when the host knows the session. */
  folderOf(sessionID: string): string | undefined;
}

/** The visible agent a session belongs to: its folder's agent, or the agent whose main conversation it is. */
function agentOf(source: InboxSource, sessionID: string): DashboardAgent | undefined {
  const folder = source.folderOf(sessionID);
  const byFolder = folder ? source.agents.find((agent) => sameFolder(agent.directory, folder)) : undefined;
  return byFolder ?? source.agents.find((agent) => agent.mainSessionId === sessionID);
}

/**
 * Approvals first (each blocks a turn), then questions, then the finished turns newest first. Each group keeps the
 * order the host reported.
 */
export function inboxItems(source: InboxSource): InboxItem[] {
  const approvals: InboxItem[] = [];
  for (const request of source.permissions) {
    const agent = agentOf(source, request.sessionID);
    if (agent) approvals.push({ kind: "approval", key: "approval:" + request.id, agent, request });
  }
  const questions: InboxItem[] = [];
  for (const form of source.forms) {
    const agent = agentOf(source, form.sessionID);
    if (agent) questions.push({ kind: "question", key: "question:" + form.id, agent, form });
  }
  const notices: Notice[] = [];
  for (const agent of source.agents) {
    const last = agent.activity.lastMessage;
    if (agent.activity.unread > 0 && last?.role === "assistant") {
      notices.push({ kind: "notice", key: "notice:" + agent.directory, agent, time: last.time, text: last.text });
    }
  }
  notices.sort((a, b) => b.time - a.time);
  return [...approvals, ...questions, ...notices];
}

/** The Dashboard badge and the Inbox card's count: every open item. */
export function inboxCount(items: readonly InboxItem[]): number {
  return items.length;
}
