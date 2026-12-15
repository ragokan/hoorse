// The marks on the side panel's session and Side chat tabs.
import { type ActivityState, type HostStore, questionInput, sessionIsRunning } from "../../core";

/**
 * A Side chat's unread mark (`hasUnreadCompletion(true, info) && !working`): its reply finished after it was last
 * looked at, and neither it nor a subagent of its still works (as the dock badge waits). The source marks Side
 * chats only: a session tab passes `sideChat` false.
 */
export function sideChatUnread(host: HostStore, sessionID: string): boolean {
  const info = host.session(sessionID);
  return !!info && (info.time.idle ?? 0) > (info.time.viewed ?? 0) && !host.subtreeWorking(sessionID);
}

/**
 * A session or Side chat tab's status (`sessionActivityState(info, status, permissions || question.human,
 * usageLimit, question.waitingForParent)`). The source's "done" draws no mark (StatusIcon): null here.
 */
export function sessionTabStatus(host: HostStore, sessionID: string): ActivityState | null {
  const question = questionInput(host.sessionForms(sessionID), host.questionAudience(sessionID));
  if (host.sessionPermissions(sessionID).length || question.human) return "needs_input";
  if (question.waitingForParent || sessionIsRunning(host.sessionStatus(sessionID))) return "running";
  const outcome = host.session(sessionID)?.outcome;
  if (outcome === "failed" && host.sessionUsageLimit(sessionID)) return "usage_limited";
  return outcome === "failed" ? "failed" : null;
}
