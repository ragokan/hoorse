// Plain text helpers for the sidebar rows: the relative time and the second line of an agent row.
import type { PersonView } from "../people/types";
import type { AgentView } from "../agents/types";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const WEEK_MS = 7 * DAY_MS;

/** "now", "5m", "2h", "2d", then "3w" for the age of a message. Empty for a time that is not known. */
export function relativeTime(time: number | undefined, now: number): string {
  if (time === undefined || !Number.isFinite(time) || time <= 0) return "";
  const age = Math.max(0, now - time);
  if (age < MINUTE_MS) return "now";
  if (age < HOUR_MS) return Math.floor(age / MINUTE_MS) + "m";
  if (age < DAY_MS) return Math.floor(age / HOUR_MS) + "h";
  if (age < WEEK_MS) return Math.floor(age / DAY_MS) + "d";
  return Math.floor(age / WEEK_MS) + "w";
}

/** The first word of a person's name ("Alex" of "Alex Example"). */
export function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] ?? "";
}

/** The folder's last segment, for the second line when an agent has no message yet. */
export function folderName(directory: string): string {
  return directory.replace(/\/+$/, "").split("/").pop() ?? "";
}

/** One line of text: the daemon's preview with its line breaks folded. */
function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/**
 * The second line of an agent row: the last message ("Sam: Can you book it?" for a person's message, the text itself
 * for the agent's), else the agent's folder.
 */
export function previewLine(agent: AgentView, people: readonly PersonView[]): string {
  const last = agent.activity.lastMessage;
  const text = last ? oneLine(last.text) : "";
  if (!last || !text) return folderName(agent.directory);
  if (last.role !== "user") return text;
  const author = last.author ? people.find((person) => person.id === last.author) : undefined;
  return author ? firstName(author.name) + ": " + text : text;
}
