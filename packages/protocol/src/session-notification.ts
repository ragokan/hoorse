import "@hoorse/protocol/arktype.config";
import { type } from "arktype";
import type { OpenCodeNativeEvent } from "./opencode.js";
import { redactText } from "./problem-log.js";
import { poolUsageLimit } from "./usage-limit.js";

const NOTIFICATIONS = {
  "session.execution.succeeded": {
    title: "Session completed",
    body: "Session completed.",
  },
  "session.execution.failed": { title: "Session failed", body: "Encountered an error." },
  "permission.asked": { title: "Permission requested", body: "Permission requested." },
  "form.created": { title: "Needs You", body: "Question asked." },
} as const;
const SessionEvent = type({
  sessionID: "string > 0",
  "action?": "string",
  "error?": { "[string]": "unknown", message: "string" },
});
const FormEvent = type({
  form: {
    sessionID: "string > 0",
    "title?": "string",
    "fields?": [
      {
        "hidden?": "boolean",
        "title?": "string",
        "description?": "string",
      },
      "[]",
    ],
  },
});
const Messages = type({
  data: [
    {
      id: "string",
      type: "string",
      "content?": [{ type: "string", "text?": "string" }, "[]"],
    },
    "[]",
  ],
});

export interface SessionAttention {
  type: keyof typeof NOTIFICATIONS;
  sessionID: string;
  eventID?: string;
  /** Only selected, redacted display text is retained in the bounded delivery queue. */
  detail?: string;
  usageLimited?: true;
}

// The plugin owns the proof that a session and its descendants have settled.
export { SessionSettlement } from "hoorse-oc-plugin/settlement-schema";

export function readSessionAttention(event: OpenCodeNativeEvent): SessionAttention | null {
  if (!isAttentionType(event.type)) return null;
  const parsed = event.type === "form.created" ? FormEvent(event.data) : SessionEvent(event.data);
  if (parsed instanceof type.errors) return null;
  const target = "form" in parsed ? parsed.form : parsed;
  if (target.sessionID === "global") return null;
  const attention: SessionAttention = {
    type: event.type,
    sessionID: target.sessionID,
    eventID: typeof event.id === "string" ? event.id : undefined,
  };
  let detail: string | undefined;
  if ("form" in parsed) {
    const form = parsed.form;
    const question = form.fields?.find(
      (field) => !field.hidden && (field.description?.trim() || field.title?.trim()),
    );
    detail = question?.description?.trim() || question?.title?.trim() || form.title;
  } else if (event.type === "session.execution.failed") {
    if (poolUsageLimit(parsed.error)) return { ...attention, usageLimited: true };
    detail = parsed.error?.message;
  } else if (event.type === "permission.asked") detail = parsed.action;
  return {
    ...attention,
    detail: detail ? truncateText(cleanText(detail), 240, 1_024) : undefined,
  };
}

function isAttentionType(type: string): type is SessionAttention["type"] {
  return Object.hasOwn(NOTIFICATIONS, type);
}

/** Read only this execution's text, never reasoning, tool output or an earlier turn's reply. */
export function sessionAssistantPreview(page: unknown, eventID?: string): string | undefined {
  if (!eventID?.startsWith("evt_")) return undefined;
  const parsed = Messages(page);
  if (parsed instanceof type.errors) return undefined;
  // OpenCode 2.2.5 commits this projected idle marker before publishing the execution event.
  const idleID = `msg_${eventID.slice(4)}`;
  const end = parsed.data.findIndex(({ id, type }) => id === idleID && type === "idle");
  if (end < 0) return undefined;
  for (const message of parsed.data.slice(end + 1)) {
    if (message.type === "idle" || message.type === "user") return undefined;
    if (message.type !== "assistant") continue;
    const text = message.content
      ?.filter((part) => part.type === "text")
      .map((part) => part.text ?? "")
      .join("\n");
    if (text?.trim()) return text;
  }
  return undefined;
}

interface SessionNotificationInput {
  serverId: string;
  attention: SessionAttention;
  session: { title?: string; location?: { directory: string } };
  assistantText?: string;
  /** Shell commands a finished session still runs; the completion says so in place of its reply. */
  commands?: number;
}

/** Expo relays push off the host: only the session name, event reason and permission tool leave. */
export function buildSessionPushNotification(
  input: Omit<SessionNotificationInput, "assistantText">,
) {
  const { attention } = input;
  return buildSessionNotification({
    serverId: input.serverId,
    session: input.session,
    commands: input.commands,
    attention: {
      type: attention.type,
      sessionID: attention.sessionID,
      usageLimited: attention.usageLimited,
      detail:
        attention.type === "permission.asked" && attention.detail
          ? `Permission requested: ${attention.detail}`
          : undefined,
    },
  });
}

/** Local desktop/in-app content; never use this preview builder for a push relay. */
export function buildSessionNotification(input: SessionNotificationInput) {
  const { attention } = input;
  const folder = input.session.location?.directory
    .replace(/[\\/]+$/u, "")
    .split(/[\\/]/u)
    .at(-1);
  const name =
    cleanText(input.session.title ?? "") || cleanText(folder ?? "") || "Untitled session";
  const usageLimited = attention.type === "session.execution.failed" && attention.usageLimited;
  const reason = usageLimited ? "Usage limited" : NOTIFICATIONS[attention.type].title;
  const title = `${reason}: ${truncateText(name, 160, 768)}`;
  let detail: string | undefined;
  if (attention.type === "session.execution.succeeded") {
    detail = input.commands
      ? `${input.commands} ${input.commands === 1 ? "command" : "commands"} still running`
      : cleanText(input.assistantText ?? "");
  } else if (attention.type === "permission.asked" || attention.type === "form.created") {
    detail = attention.detail;
  }
  let body = detail || NOTIFICATIONS[attention.type].body;
  if (usageLimited) body = "Usage limit reached. Try again after capacity resets.";
  const data = { serverId: input.serverId, sessionID: attention.sessionID };
  // Leave room for Expo/APNs/FCM envelopes under the 4 KiB provider limit. Never shorten IDs.
  if (bytes(JSON.stringify(data)) > 512) return null;
  const remaining = 2_048 - bytes(JSON.stringify({ title, body: "", data }));
  return { title, body: truncateText(body, 240, Math.min(1_024, remaining)), data };
}

const BOARD_ALERTS = {
  "checks-failing": "Checks failed on your pull request",
  "changes-requested": "Changes requested on your pull request",
  "review-requested": "Review requested from you",
} as const;
export type BoardAlertReason = keyof typeof BOARD_ALERTS;

/** The three My work reasons that notify; not "ready to merge", not assigned issues. */
export function isBoardAlertReason(reason: string): reason is BoardAlertReason {
  return Object.hasOwn(BOARD_ALERTS, reason);
}

/**
 * A Board alert for the relay and the desktop sender alike: the reason as the title, then the pull
 * request's number, its title and its repository's name. The title goes over Expo like a session's
 * name does, so it is redacted first (a secret cut by the limit would no longer match) and then cut
 * to 80 graphemes. `board` is the item's canonical ref, which a tap opens.
 */
export function buildBoardAlertNotification(input: {
  serverId: string;
  reason: BoardAlertReason;
  ref: string;
  number: number;
  title: string;
  /** "owner/name"; only the name is sent. */
  repo: string;
}) {
  const data = { serverId: input.serverId, board: input.ref };
  // The wire's own limits (BoardNotificationMessageSchema). Never shorten an identity.
  if (input.ref.length > 300 || input.serverId.length > 256 || bytes(JSON.stringify(data)) > 512)
    return null;
  const title = truncateText(cleanText(input.title), 80, 512);
  const repo = input.repo.split("/").at(-1);
  const body = `#${input.number}${title ? ` ${title}` : ""}${repo ? ` · ${repo}` : ""}`;
  return { title: BOARD_ALERTS[input.reason], body: truncateText(body, 240, 1_024), data };
}

function cleanText(text: string): string {
  const normalized = text
    .replace(/\p{Cc}/gu, (character) => ("\n\r\t".includes(character) ? character : ""))
    .replace(/\p{Surrogate}/gu, "�");
  const lines: string[] = [];
  let fence: string | undefined;
  for (const line of redactText(normalized).split(/\r?\n/u)) {
    const marker = /^\s{0,3}(`{3,}|~{3,})/u.exec(line)?.[1];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker[0] === fence[0] && marker.length >= fence.length) fence = undefined;
    } else if (!fence) lines.push(line);
  }
  return lines.join(" ").replace(/\s+/gu, " ").trim();
}

const encoder = new TextEncoder();
const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
function bytes(text: string): number {
  return encoder.encode(text).byteLength;
}
function textBytes(text: string): number {
  return bytes(JSON.stringify(text)) - 2;
}
function truncateText(text: string, maxGraphemes: number, maxBytes: number): string {
  const parts: string[] = [];
  let size = 0;
  for (const { segment } of segmenter.segment(text)) {
    const next = textBytes(segment);
    if (parts.length >= maxGraphemes || size + next > maxBytes) {
      while (parts.length >= maxGraphemes || size + 3 > maxBytes) size -= textBytes(parts.pop()!);
      return parts.join("").trimEnd() + "…";
    }
    parts.push(segment);
    size += next;
  }
  return text;
}
