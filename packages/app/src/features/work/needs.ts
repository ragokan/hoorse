// The Work card's Needs you rows: open needs_user items, pending questions, forms and permissions
// and the last run stopped on an error, across the session and its native descendants. Pure.
//   Contract: ~/.local/state/hoorse/work-card/INTERFACES.md §6
import type { FormInfo, PermissionRequest, SessionInfo } from "../../core";
import { readWork } from "@hoorse/protocol/work";

export type NeedKind = "needs_user" | "question" | "form" | "permission" | "error";

export type NeedJump =
  | { kind: "message"; sessionID: string; messageID: string; callID?: string }
  | { kind: "dock" }
  | { kind: "session"; sessionID: string };

export interface Need {
  key: string;
  kind: NeedKind;
  /** The session it belongs to (this one or a descendant). */
  sessionID: string;
  /** needs_user: its title. permission: the command or pattern. question/form: its first question or title. error: the error's message, one line. */
  title: string;
  /** needs_user only. */
  detail?: string;
  /** The subagent's title when sessionID is not the card's session. */
  source?: string;
  /** Epoch ms. */
  since: number;
  jump: NeedJump;
  /** needs_user only: the id for needs.resolve. */
  needID?: string;
}

/** The last run stopped on an error, as read from its closing idle message. */
export interface FailedRun {
  message: string;
  messageID: string;
  since: number;
}

/** One member of the session family: the session or a native descendant, with its pending inputs. */
export interface NeedSession {
  session: SessionInfo;
  permissions?: readonly PermissionRequest[];
  forms?: readonly FormInfo[];
  /** Set when this member's last run stopped on an error (its closing idle message). */
  error?: FailedRun | null;
}

export interface CollectNeedsInput {
  /** The card's session. */
  sessionID: string;
  /** The session and its native descendants, in any order. */
  members: readonly NeedSession[];
}

/** One line, trimmed: error messages and form titles may carry line breaks. */
function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** The first question of a form: the first field's title (or its description, then key), else the form's title. */
function formTitle(form: FormInfo): string {
  for (const field of form.fields) {
    const title = "title" in field && typeof field.title === "string" ? oneLine(field.title) : "";
    if (title) return title;
  }
  const title = oneLine(form.title ?? "");
  return title || "Question";
}

/** A permission's command or pattern: metadata.command, else its first resource, else its action. */
function permissionTitle(request: PermissionRequest): string {
  const command = request.metadata?.command;
  if (typeof command === "string" && oneLine(command)) return oneLine(command);
  const resource = request.resources.find((entry) => oneLine(entry));
  if (resource) return oneLine(resource);
  return oneLine(request.action) || "Permission";
}

function needsUser(sessionID: string, member: NeedSession, cardSessionID: string, out: Need[]): void {
  const record = readWork(member.session);
  if (!record) return;
  const source = member.session.id !== cardSessionID ? member.session.title : undefined;
  for (const need of record.needs) {
    out.push({
      key: `needs_user:${member.session.id}:${need.id}`,
      kind: "needs_user",
      sessionID: member.session.id,
      title: oneLine(need.title),
      ...(need.detail ? { detail: need.detail } : {}),
      ...(source ? { source } : {}),
      since: need.created,
      jump: { kind: "message", sessionID: member.session.id, messageID: need.messageID, callID: need.callID },
      needID: need.id,
    });
  }
}

function pendingInputs(sessionID: string, member: NeedSession, cardSessionID: string, out: Need[]): void {
  const own = member.session.id === cardSessionID;
  // A pending input of a descendant is reached by opening that session; this session's sits in the dock.
  const jump: NeedJump = own ? { kind: "dock" } : { kind: "session", sessionID: member.session.id };
  const source = own ? undefined : member.session.title;
  // Pending inputs carry no timestamp of their own: the run that asked for them is the closest anchor.
  const since = member.session.time.busy ?? member.session.time.updated ?? member.session.time.created ?? 0;
  for (const request of member.permissions ?? []) {
    out.push({
      key: `permission:${member.session.id}:${request.id}`,
      kind: "permission",
      sessionID: member.session.id,
      title: permissionTitle(request),
      ...(source ? { source } : {}),
      since,
      jump,
    });
  }
  for (const form of member.forms ?? []) {
    const kind: NeedKind = form.metadata?.kind === "question" ? "question" : "form";
    out.push({
      key: `${kind}:${member.session.id}:${form.id}`,
      kind,
      sessionID: member.session.id,
      title: formTitle(form),
      ...(source ? { source } : {}),
      since,
      jump,
    });
  }
}

function failedRun(member: NeedSession, cardSessionID: string, out: Need[]): void {
  const error = member.error;
  if (!error) return;
  const title = oneLine(error.message);
  if (!title) return;
  const source = member.session.id !== cardSessionID ? member.session.title : undefined;
  out.push({
    key: `error:${member.session.id}:${error.messageID}`,
    kind: "error",
    sessionID: member.session.id,
    title,
    ...(source ? { source } : {}),
    since: error.since,
    jump: { kind: "message", sessionID: member.session.id, messageID: error.messageID },
  });
}

/** Every open need of the session family, oldest first; ties keep a stable order by key. */
export function collectNeeds(input: CollectNeedsInput): Need[] {
  const out: Need[] = [];
  for (const member of input.members) {
    needsUser(input.sessionID, member, input.sessionID, out);
    pendingInputs(input.sessionID, member, input.sessionID, out);
    failedRun(member, input.sessionID, out);
  }
  out.sort((a, b) => (a.since !== b.since ? a.since - b.since : a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return out;
}

/** Only a needs_user item can be dismissed from the card (needs.resolve). */
export function isDismissible(need: Need): boolean {
  return need.kind === "needs_user" && need.needID !== undefined;
}

/** The optimistic-removal key of a dismissible need. */
export function needKey(need: Pick<Need, "sessionID" | "needID">): string {
  return `${need.sessionID}\0${need.needID ?? ""}`;
}
