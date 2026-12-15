import { computed, type Accessor } from "nsh";
import type { AgentMessage } from "./agent-message-contract";
import { isRecord } from "@hoorse/protocol/guards";
import type { AgentMessageEvent } from "./stream-types";

/**
 * What a message from another agent shows as a row. Everything here comes from the stored
 * `agentMessage`: the badge from its `event`, the body from its reply, request, `note` or group
 * summary, never from guessing at the daemon's wording. Free-form messages carry no intent, so
 * they get no badge.
 */

type AgentMessageBadgeTone = "success" | "warning" | "error" | "muted";

interface AgentMessageBadge {
  label: string;
  tone: AgentMessageBadgeTone;
}

interface AgentMessageRowModel {
  /** Null for a free-form message: the wire carries no intent for it. */
  badge: AgentMessageBadge | null;
  /** What opening the row shows. A notification's body is stripped of the daemon's plumbing. */
  body: string;
  /** First meaningful line of the body as plain text, for the collapsed row. */
  preview: string;
  /**
   * What the row shows beside the sender: the preview of a long body, all of a short one. Plain
   * text with the Markdown syntax dropped; `body` keeps it for the opened view to render.
   */
  inlineText: string;
  lineCount: number;
  /** False when the whole body is short enough to show in the row, with no expander. */
  collapsible: boolean;
}

type AgentMessageParts = Pick<AgentMessage, "sender" | "text" | "group" | "note"> & {
  event: AgentMessageEvent;
};

const SHORT_MESSAGE_MAX_LINES = 2;
/** One long paragraph is a single line to split on, but not to read. */
const SHORT_MESSAGE_MAX_CHARS = 160;

const CODE_FENCE_LINE = /^\s*(?:```|~~~)[\w+-]*\s*$/;

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

const PERMISSION_OPEN = "<permission-request>";
const PERMISSION_CLOSE = "</permission-request>";
const RESPONSE_OPEN = "<agent-response>";
const RESPONSE_CLOSE = "</agent-response>";

interface NotificationSections {
  /** The JSON inside the permission request section. */
  request: string | null;
  /** The child's reply, as it was written. */
  response: string | null;
  /** The text outside the request and reply sections, as it was written. */
  prose: string;
}

/**
 * Finds the sections of a notification the way `formatFinishNotificationBody` builds it: lines for
 * the parent, then a permission request, then the reply, each tag on a line of its own. A reply is free text, so it can hold
 * either closing tag; the outer sections are found by position instead. The reply is last, so it
 * ends on the text's last line, and an opening tag line cannot appear before it. The request is
 * `JSON.stringify` output, which keeps every string on one line, so the line that is only the
 * closing tag is the real one.
 */
function splitSections(text: string): NotificationSections {
  const lines = text.split("\n");
  let last = lines.length - 1;
  while (last >= 0 && lines[last].trim() === "") last -= 1;
  const responseOpen = lines.indexOf(RESPONSE_OPEN);
  const hasResponse = responseOpen >= 0 && last > responseOpen && lines[last] === RESPONSE_CLOSE;
  const before = hasResponse ? lines.slice(0, responseOpen) : lines;
  const requestOpen = before.indexOf(PERMISSION_OPEN);
  const requestClose = requestOpen < 0 ? -1 : before.indexOf(PERMISSION_CLOSE, requestOpen + 1);
  const hasRequest = requestClose > requestOpen;
  const prose = hasRequest
    ? [...before.slice(0, requestOpen), ...before.slice(requestClose + 1)]
    : before;
  return {
    request: hasRequest
      ? before
          .slice(requestOpen + 1, requestClose)
          .join("\n")
          .trim()
      : null,
    response: hasResponse
      ? lines
          .slice(responseOpen + 1, last)
          .join("\n")
          .trim()
      : null,
    prose: prose.join("\n"),
  };
}

function readPermissionRequest(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const payload: unknown = JSON.parse(raw);
    return isRecord(payload) && isRecord(payload.request) ? payload.request : null;
  } catch {
    return null;
  }
}

function permissionLines(request: Record<string, unknown>): string[] {
  if (request.kind === "question" && isRecord(request.input)) {
    const questions = Array.isArray(request.input.questions) ? request.input.questions : [];
    const asked = questions.flatMap((entry) =>
      isRecord(entry) && asString(entry.question) ? [asString(entry.question)!] : [],
    );
    if (asked.length > 0) return asked;
  }
  const title = asString(request.title) ?? asString(request.name);
  const lines = [title, asString(request.description)];
  if (isRecord(request.detail)) {
    const { type, command } = request.detail;
    const shell = type === "shell" ? asString(command) : undefined;
    if (shell && !title?.includes(shell)) lines.push(`$ ${shell}`);
  }
  return lines.filter((line): line is string => line !== undefined);
}

function notificationBody(message: AgentMessageParts): {
  body: string;
  question: boolean;
} {
  // A finish group's text is its summary, and holds no reply or request.
  if (message.group) return { body: message.text, question: false };
  const sections = splitSections(message.text);
  const request = readPermissionRequest(sections.request);
  if (message.event === "permission-required" && request) {
    return {
      body: permissionLines(request).join("\n"),
      question: request.kind === "question",
    };
  }
  // An error is something a person acts on, so it never shows empty: one that carries no note
  // (stored before the daemon wrote notes, or sent by a daemon that doesn't) keeps the daemon's own
  // text, nothing cut out of it. A finish, a close or a cancel is said by its badge.
  const unexplained = message.event === "errored" ? sections.prose.trim() : "";
  return { body: sections.response ?? message.note ?? unexplained, question: false };
}

const THEMATIC_BREAK = /^\s*([-*_=])(?:\s*\1){2,}\s*$/;
/** What is left of a line that was only Markdown syntax. */
const SYNTAX_ONLY = /^[\s*_~`#>|-]*$/;

// Emphasis opens after the start of the line, a space or an opening bracket or quote, and closes
// before the end, a space or closing punctuation. A star or underscore inside a word, a path or a
// glob (`src/**/*.ts`, `__init__.py`, `snake_case`) is part of the text.
const BEFORE = "(^|[\\s(\\[\"'])";
const AFTER = "(?=$|[\\s)\\]\"'!?,;:]|\\.(?:\\s|$))";
const INNER = "([^\\s*_~](?:.*?[^\\s*_~])?)";
const emphasis = (mark: string) => new RegExp(`${BEFORE}${mark}${INNER}${mark}${AFTER}`, "g");
const STRONG_STAR = emphasis("\\*\\*");
const STRONG_UNDERSCORE = emphasis("__");
const STRIKETHROUGH = emphasis("~~");
const EMPHASIS_STAR = emphasis("\\*");
const EMPHASIS_UNDERSCORE = emphasis("_");

const CODE_SPAN = /`+([^`]+)`+/g;
// Private-use marks that stand in for a code span while the prose around it is read.
const CODE_OPEN = "\uE000";
const CODE_CLOSE = "\uE001";
const CODE_MARK = new RegExp(`${CODE_OPEN}(\\d+)${CODE_CLOSE}`, "g");

/**
 * One line as the collapsed row shows it: the Markdown syntax dropped, the words kept. The row
 * is plain text, so a heading marker or a pair of stars would show as typed. What is inside a
 * code span is not Markdown, so it comes through exactly as written, minus the backticks.
 */
function plainLine(line: string): string {
  if (CODE_FENCE_LINE.test(line) || THEMATIC_BREAK.test(line)) return "";
  const code: string[] = [];
  const plain = line
    .replace(CODE_SPAN, (_span, text: string) => `${CODE_OPEN}${code.push(text) - 1}${CODE_CLOSE}`)
    .replace(/^\s{0,3}(?:>\s?)+/, "")
    .replace(/^\s{0,3}#{1,6}(?:\s+|$)/, "")
    .replace(/^\s*(?:[-*+]|\d{1,9}[.)])(?:\s+|$)(?:\[[ xX]\]\s+)?/, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(STRONG_STAR, "$1$2")
    .replace(STRONG_UNDERSCORE, "$1$2")
    .replace(STRIKETHROUGH, "$1$2")
    .replace(EMPHASIS_STAR, "$1$2")
    .replace(EMPHASIS_UNDERSCORE, "$1$2")
    .trim();
  return SYNTAX_ONLY.test(plain)
    ? ""
    : plain.replace(CODE_MARK, (_mark, index: string) => code[Number(index)]);
}

function badgeFor(event: AgentMessageEvent, question: boolean): AgentMessageBadge | null {
  switch (event) {
    case "message":
    case "peer-message":
      return null;
    case "finished":
      return { label: "Finished", tone: "success" };
    case "errored":
      return { label: "Errored", tone: "error" };
    case "usage-limited":
      return { label: "Usage limited", tone: "warning" };
    case "canceled":
      return { label: "Canceled", tone: "muted" };
    case "closed":
      return { label: "Closed", tone: "muted" };
    case "question-required":
      return { label: "Question", tone: "warning" };
    case "permission-required":
      return { label: question ? "Question" : "Needs permission", tone: "warning" };
  }
}

export const agentMessageRowModelWork = { builds: 0 };

export function buildAgentMessageRowModel(message: AgentMessageParts): AgentMessageRowModel {
  agentMessageRowModelWork.builds += 1;
  const { event } = message;
  if (event === "peer-message") {
    const preview = message.text.trim().split("\n", 1)[0] ?? "";
    return {
      badge: null,
      body: preview,
      preview,
      inlineText: preview,
      lineCount: 1,
      collapsible: false,
    };
  }
  const { body, question } =
    event === "message" ? { body: message.text, question: false } : notificationBody(message);
  const trimmed = body.trim();
  const lines = trimmed === "" ? [] : trimmed.split("\n");
  const short =
    lines.length <= SHORT_MESSAGE_MAX_LINES && trimmed.length <= SHORT_MESSAGE_MAX_CHARS;
  const plain = lines.map(plainLine).filter((line) => line !== "");
  const preview = plain[0] ?? "";
  return {
    badge: badgeFor(event, question),
    body,
    preview,
    inlineText: short ? plain.join("\n") : preview,
    lineCount: lines.length,
    collapsible: !short,
  };
}

/** A row's model, built once per change of the message parts it reads. */
export function createAgentMessageRowModel(message: AgentMessageParts): Accessor<AgentMessageRowModel> {
  return computed(() => buildAgentMessageRowModel(message));
}
