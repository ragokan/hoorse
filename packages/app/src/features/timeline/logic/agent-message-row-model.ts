import { computed, type Accessor } from "nsh";
import type { AgentMessage } from "../../../core/index";
import type { AgentMessageEvent } from "./stream-types";

/**
 * What a message from another agent shows as a row. Everything here comes from the stored
 * `agentMessage`: the badge from its `event`, the body from its text or `note`, never from guessing
 * at the daemon's wording. Free-form messages carry no intent, so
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

type AgentMessageParts = Pick<AgentMessage, "sender" | "text" | "note"> & {
  event: AgentMessageEvent;
};

const SHORT_MESSAGE_MAX_LINES = 2;
/** One long paragraph is a single line to split on, but not to read. */
const SHORT_MESSAGE_MAX_CHARS = 160;

const CODE_FENCE_LINE = /^\s*(?:```|~~~)[\w+-]*\s*$/;

/**
 * The body of a notification: the note the row's builder wrote, or for an error without one the
 * text it came with, so an error never shows empty. A finish, a close or a cancel is said by its
 * badge.
 */
function notificationBody(message: AgentMessageParts): string {
  return message.note ?? (message.event === "errored" ? message.text.trim() : "");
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

function badgeFor(event: AgentMessageEvent): AgentMessageBadge | null {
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
    case "question-required":
      return { label: "Question", tone: "warning" };
    case "permission-required":
      return { label: "Needs permission", tone: "warning" };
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
  const body = event === "message" ? message.text : notificationBody(message);
  const trimmed = body.trim();
  const lines = trimmed === "" ? [] : trimmed.split("\n");
  const short =
    lines.length <= SHORT_MESSAGE_MAX_LINES && trimmed.length <= SHORT_MESSAGE_MAX_CHARS;
  const plain = lines.map(plainLine).filter((line) => line !== "");
  const preview = plain[0] ?? "";
  return {
    badge: badgeFor(event),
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
