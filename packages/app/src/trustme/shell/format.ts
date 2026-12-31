// Plain text helpers for the sidebar rows: the relative time and the second line of an agent row.
import type { PersonView } from "../people/types";
import type { AgentView } from "../agents/types";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const WEEK_MS = 7 * DAY_MS;

/** "now", "5 min", "2 h", "1 day", then "3 weeks" for the age of a message. Empty for a time that is not known. */
export function relativeTime(time: number | undefined, now: number): string {
  if (time === undefined || !Number.isFinite(time) || time <= 0) return "";
  const age = Math.max(0, now - time);
  const count = (unit: number, name: string) => {
    const n = Math.floor(age / unit);
    return n + " " + name + (n === 1 ? "" : "s");
  };
  if (age < MINUTE_MS) return "now";
  if (age < HOUR_MS) return Math.floor(age / MINUTE_MS) + " min";
  if (age < DAY_MS) return Math.floor(age / HOUR_MS) + " h";
  return age < WEEK_MS ? count(DAY_MS, "day") : count(WEEK_MS, "week");
}

/** The first word of a person's name ("Alex" of "Alex Example"). */
export function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] ?? "";
}

/** One line of text: the daemon's preview with its line breaks folded. */
function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/**
 * What an agent said last ("Sam: Can you book it?" for a person's message, the text itself for the agent's), or an
 * invitation while nobody has.
 */
export function previewLine(agent: AgentView, people: readonly PersonView[]): string {
  const last = agent.activity.lastMessage;
  const text = last ? oneLine(last.text) : "";
  if (!last || !text) return "Say hello";
  if (last.role !== "user") return text;
  const author = last.author ? people.find((person) => person.id === last.author) : undefined;
  return author ? firstName(author.name) + ": " + text : text;
}

/** What a working agent does: the step it is on, what it last said, or whose message it works on. */
export function workingLine(agent: AgentView, people: readonly PersonView[], me: string | undefined, step: string | undefined): string {
  if (step) return step;
  const last = agent.activity.lastMessage;
  if (!last) return "Working";
  if (last.role !== "user" && last.text.trim()) return oneLine(last.text);
  const author = last.author === me ? "you" : people.find((person) => person.id === last.author)?.name;
  return author ? "Working on what " + firstName(author) + " asked" : "Working";
}
