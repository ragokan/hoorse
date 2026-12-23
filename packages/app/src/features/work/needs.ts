// The Work card's Attention rows: open needs_user items, pending questions, forms and permissions
// and the last run stopped on an error, of the card's own session, plus the pending permissions and
// forms of its native subagents (what only the user can answer; a subagent's needs_user items and
// failed runs are not listed). Pure.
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
  /** The session it belongs to (the card's, or a subagent's for a pending permission or form). */
  sessionID: string;
  /** needs_user: its title. permission: the command or pattern. question/form: its first question or title. error: the error's message, one line. */
  title: string;
  /**
   * The message under the title, one line (the row clamps it to two). needs_user: its detail. permission: OpenCode's message for the
   * request. question/form: the description of the field the title came from. None for an error.
   */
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

/** A session with its pending inputs: the card's own, or one of its subagents. */
export interface NeedSession {
  session: SessionInfo;
  permissions?: readonly PermissionRequest[];
  forms?: readonly FormInfo[];
  /** Set when the session's last run stopped on an error (its closing idle message). */
  error?: FailedRun | null;
}

/** One line, trimmed: commands, error messages and form titles may carry line breaks. */
function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/**
 * `{ detail }` for a message with something in it, else nothing: a need without a message stays one line. The message is
 * Markdown: a code block's fence lines go, and so do the fences around code on one line.
 */
function withDetail(text: unknown): { detail?: string } {
  if (typeof text !== "string") return {};
  const detail = oneLine(text.replace(/^[ \t]*(?:`{3,}[^`\n]*|~{3,}.*)$/gm, "").replace(/(`{3,})(.+?)\1/g, "$2"));
  return detail ? { detail } : {};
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

/** The description of the field a form's title comes from, when that field has a title of its own. */
function formDetail(form: FormInfo): unknown {
  for (const field of form.fields) {
    if ("title" in field && typeof field.title === "string" && oneLine(field.title)) return "description" in field ? field.description : undefined;
  }
  return undefined;
}

/** A permission's command or pattern: metadata.command, else its first resource, else its action. */
function permissionTitle(request: PermissionRequest): string {
  const command = request.metadata?.command;
  if (typeof command === "string" && oneLine(command)) return oneLine(command);
  const resource = request.resources.find((entry) => oneLine(entry));
  if (resource) return oneLine(resource);
  return oneLine(request.action) || "Permission";
}

function needsUser(member: NeedSession, out: Need[]): void {
  const record = readWork(member.session);
  if (!record) return;
  for (const need of record.needs) {
    out.push({
      key: `needs_user:${member.session.id}:${need.id}`,
      kind: "needs_user",
      sessionID: member.session.id,
      title: oneLine(need.title),
      ...withDetail(need.detail),
      since: need.created,
      jump: { kind: "message", sessionID: member.session.id, messageID: need.messageID, callID: need.callID },
      needID: need.id,
    });
  }
}

function pendingInputs(member: NeedSession, own: boolean, out: Need[]): void {
  // The card's own pending input sits in the dock; a subagent's is reached by opening that session.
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
      ...withDetail(request.message),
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
      ...withDetail(formDetail(form)),
      ...(source ? { source } : {}),
      since,
      jump,
    });
  }
}

function failedRun(member: NeedSession, out: Need[]): void {
  const error = member.error;
  if (!error) return;
  const title = oneLine(error.message);
  if (!title) return;
  out.push({
    key: `error:${member.session.id}:${error.messageID}`,
    kind: "error",
    sessionID: member.session.id,
    title,
    since: error.since,
    jump: { kind: "message", sessionID: member.session.id, messageID: error.messageID },
  });
}

/**
 * Every open need of the session and the pending permissions and forms of its subagents, oldest first;
 * ties keep a stable order by key.
 */
export function collectNeeds(member: NeedSession, subagents: readonly NeedSession[] = []): Need[] {
  const out: Need[] = [];
  needsUser(member, out);
  pendingInputs(member, true, out);
  failedRun(member, out);
  for (const subagent of subagents) pendingInputs(subagent, false, out);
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
