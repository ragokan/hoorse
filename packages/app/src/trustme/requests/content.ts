// What a waiting request would do, read from the tool call it stands for (trustme/opencode-plugin/src/google/tools.ts). An
// email or an event is shown as one only when every field is known and of its kind: anything else (`other`) shows all of it.
import { isRecord } from "@hoorse/protocol/guards";
import { showHiddenCharacters } from "@hoorse/protocol/hidden-characters";
import { formatTimeOfDay, type PermissionRequest } from "../../core";
import { askWords, listed } from "./words";

/** An address as the tool has it; `name` when it carries one, or when its part before the @ reads as one. */
export interface Address {
  name?: string;
  address: string;
}
export interface Email {
  to: Address[];
  cc: Address[];
  bcc: Address[];
  subject: string;
  body: string;
  /** The formatted version's words, when they are not `body`'s: most mail apps show it in place of `body`. */
  formatted?: string;
  reply: boolean;
}
export interface Event {
  title: string;
  start: Date;
  /** "Thursday 7 January", with the year when it is not this year's. */
  day: string;
  /** "14:00 to 16:00", and the last day when it ends on another. */
  time: string;
  /** Said when the times are not the reader's clock. */
  zone?: string;
  place?: string;
  notes?: string;
  guests: Address[];
  /** A calendar other than the person's own first one. */
  calendar?: string;
}
export type Wish =
  | { kind: "email"; email: Email }
  | { kind: "event"; event: Event }
  | { kind: "draft" }
  /** `rows`: the input field by field, when that shows all of it. */
  | { kind: "other"; title: string; rows?: [name: string, value: string][] };

const KNOWN = {
  gmail_send_message: ["to", "cc", "bcc", "subject", "body", "htmlBody", "replyToMessageId"],
  calendar_create_event: ["calendarId", "summary", "startTime", "endTime", "timeZone", "description", "location", "attendees"],
};
const shown = (value: string) => showHiddenCharacters(value).trim();
const isText = (value: unknown): value is string | undefined => value === undefined || typeof value === "string";
const isTexts = (value: unknown): value is string[] | undefined => value === undefined || (Array.isArray(value) && value.every((entry) => typeof entry === "string"));

export function parseAddress(value: string): Address {
  const text = shown(value);
  const named = /^"?([^"<>]*?)"?\s*<([^<>]+)>$/.exec(text);
  if (named) return named[1] ? { name: named[1], address: named[2]! } : { address: named[2]! };
  const local = /^([a-z]+(?:[._-][a-z]+)*)@[^@\s]+$/i.exec(text)?.[1];
  return local ? { name: local.split(/[._-]/).map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(" "), address: text } : { address: text };
}

/** "Jo, Priya and 8 others": the first few by name, the rest counted, nobody left out. */
export function people(addresses: readonly Address[], most = 3): string {
  const names = addresses.map((entry) => entry.name ?? entry.address);
  return names.length <= most ? listed(names) : listed([...names.slice(0, most - 1), names.length - most + 1 + " others"]);
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
/** What an HTML email says, with where its links lead and that it has pictures. */
function htmlWords(html: string): string {
  return html
    .replace(/<(style|script|head)\b[\s\S]*?<\/\1>/gi, "")
    .replace(/<a\b[^>]*\bhref\s*=\s*["']?([^"'\s>]+)[^>]*>([\s\S]*?)<\/a>/gi, "$2 ($1)")
    .replace(/<img\b[^>]*>/gi, "[picture]")
    .replace(/<(br|\/p|\/div|\/li|\/tr|\/h\d)\b[^>]*>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&(?:#(\d+)|(\w+));/g, (all, code: string | undefined, name: string | undefined) => (code ? String.fromCodePoint(Math.min(Number(code), 0x10ffff)) : (ENTITIES[name!] ?? all)))
    .replace(/[ \t]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .trim();
}
function formattedWords(html: string, body: string): { formatted?: string } {
  const words = htmlWords(html);
  const same = words.replace(/\s+/g, " ").trim() === body.replace(/\s+/g, " ").trim();
  return { formatted: same ? "The same words, with formatting." : shown(words) || "Nothing that can be read as words." };
}

function readEmail(input: Record<string, unknown>, resources: readonly string[]): Email | undefined {
  const { to, cc, bcc, subject, body, htmlBody, replyToMessageId } = input;
  if (!isTexts(to) || !isTexts(cc) || !isTexts(bcc) || !isText(subject) || !isText(body) || !isText(htmlBody) || !isText(replyToMessageId)) return undefined;
  const all = [...(to ?? []), ...(cc ?? []), ...(bcc ?? [])];
  // The request names everyone it goes to: a call that says otherwise is not the one being approved.
  if (all.length === 0 || all.length !== resources.length || all.some((entry) => !resources.includes(entry))) return undefined;
  return {
    to: (to ?? []).map(parseAddress),
    cc: (cc ?? []).map(parseAddress),
    bcc: (bcc ?? []).map(parseAddress),
    subject: shown(subject ?? ""),
    body: shown(body ?? ""),
    ...(htmlBody?.trim() ? formattedWords(htmlBody, body ?? "") : {}),
    reply: !!replyToMessageId,
  };
}

const RFC3339 = /^(\d{4})-(\d\d)-(\d\d)[Tt ](\d\d):(\d\d)(?::\d\d(?:\.\d+)?)?(Z|z|[+-]\d\d:\d\d)?$/;

/** A time as the tool wrote it: on the reader's clock when it says its offset, else as written. */
function readTime(value: unknown): { at: Date; written: string; fixed: boolean } | undefined {
  const match = typeof value === "string" ? RFC3339.exec(value.trim()) : null;
  if (!match) return undefined;
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const wall = new Date(year, month - 1, day, hour, minute);
  // The digits must be a real day and time: "2027-02-30" would roll over to March.
  if (wall.getMonth() !== month - 1 || wall.getDate() !== day || wall.getHours() !== hour) return undefined;
  const fixed = match[6] !== undefined;
  const at = fixed ? new Date((value as string).trim().replace(" ", "T")) : wall;
  if (Number.isNaN(at.getTime())) return undefined;
  return { at, written: match[4] + ":" + match[5], fixed: fixed && at.getTime() !== wall.getTime() };
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
/** A day's three parts, the month with the year when it is not `now`'s. */
export function dayParts(date: Date, now = new Date()): [weekday: string, day: string, month: string] {
  const year = date.getFullYear() === now.getFullYear() ? "" : " " + date.getFullYear();
  return [WEEKDAYS[date.getDay()]!, String(date.getDate()), MONTHS[date.getMonth()] + year];
}
/** "Thursday 7 January". */
export const dayWords = (date: Date, now = new Date()): string => dayParts(date, now).join(" ");
const shortDay = (date: Date) => dayParts(date, date).map((part) => part.slice(0, 3)).join(" ");

function readEvent(input: Record<string, unknown>, resources: readonly string[], now: Date): Event | undefined {
  const { calendarId, summary, timeZone, description, location, attendees } = input;
  if (typeof summary !== "string" || !resources.includes(summary) || !isText(calendarId) || !isText(timeZone) || !isText(description) || !isText(location) || !isTexts(attendees)) return undefined;
  const start = readTime(input.startTime);
  const end = readTime(input.endTime);
  if (!start || !end) return undefined;
  const sameDay = start.at.toDateString() === end.at.toDateString();
  const offset = start.fixed || end.fixed;
  const own = !timeZone || timeZone === deviceZone();
  return {
    title: shown(summary),
    start: start.at,
    day: dayWords(start.at, now),
    time: formatTimeOfDay(start.at) + " to " + formatTimeOfDay(end.at) + (sameDay ? "" : " on " + dayWords(end.at, now)),
    ...(offset
      ? { zone: "On your clock. It starts at " + start.written + (timeZone ? " in " + zoneName(timeZone) : " where it happens") + "." }
      : own
        ? {}
        : { zone: "Time in " + zoneName(timeZone) + ", not on your clock." }),
    ...(location?.trim() ? { place: shown(location) } : {}),
    ...(description?.trim() ? { notes: shown(description) } : {}),
    guests: (attendees ?? []).map(parseAddress),
    ...(calendarId && calendarId !== "primary" ? { calendar: shown(calendarId) } : {}),
  };
}

const zoneName = (zone: string | undefined) => shown(zone ?? "").split("/").at(-1)!.replace(/_/g, " ");
function deviceZone(): string | undefined {
  try {
    return new Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    return undefined;
  }
}

/** The input as "name: value" rows, or undefined when a value needs more than a line of words. */
function plainRows(input: Record<string, unknown>): [string, string][] | undefined {
  const rows: [string, string][] = [];
  for (const [key, value] of Object.entries(input)) {
    const values = Array.isArray(value) ? value : [value];
    if (values.some((entry) => entry !== null && typeof entry === "object")) return undefined;
    const text = values.map(String).join(", ");
    if (text.length > 300 || text.includes("\n")) return undefined;
    rows.push([key.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").toLowerCase(), shown(text)]);
  }
  return rows.length ? rows : undefined;
}

/** What a request is about that its call's input does not say, as a folder outside its own. */
function unsaid(resources: readonly string[], input: unknown): string[] {
  const said = JSON.stringify(input ?? "");
  return resources.filter((entry) => entry !== "*" && !said.includes(JSON.stringify(entry).slice(1, -1)));
}

/** Everything a request holds, as it is: its call's input and what it is about. */
export function rawText(request: Pick<PermissionRequest, "action" | "resources">, input: unknown): string {
  const said = isRecord(input)
    ? Object.entries(input).map(([key, value]) => key + ": " + (typeof value === "string" ? value : JSON.stringify(value, null, 2)))
    : input === undefined ? [] : [typeof input === "string" ? input : JSON.stringify(input, null, 2)];
  const lines = [...said, ...unsaid(request.resources, input).map((entry) => (said.length ? "about: " + entry : entry))];
  return showHiddenCharacters([request.action, ...lines].join("\n"));
}

/** What a request asks for. `input` is the tool call's, undefined when the call could not be found. */
export function readWish(request: Pick<PermissionRequest, "action" | "resources">, input: unknown, now = new Date()): Wish {
  const { action, resources } = request;
  if (action === "gmail_send_draft") return { kind: "draft" };
  const fields = KNOWN[action as keyof typeof KNOWN];
  if (fields && isRecord(input) && Object.keys(input).every((key) => fields.includes(key))) {
    const email = action === "gmail_send_message" ? readEmail(input, resources) : undefined;
    if (email) return { kind: "email", email };
    const event = action === "calendar_create_event" ? readEvent(input, resources, now) : undefined;
    if (event) return { kind: "event", event };
  }
  const title = action === "gmail_send_message" ? "Send an email?" : action === "calendar_create_event" ? "Add something to the calendar?" : askWords(action);
  const rows = isRecord(input) && !fields ? plainRows(input) : undefined;
  const about = unsaid(resources, input);
  return { kind: "other", title, ...(rows ? { rows: about.length ? [...rows, ["about", about.map(shown).join(", ")]] : rows } : {}) };
}

/** The request in one line, for the sidebar: “Send “Friday dinner” to Jo and Priya?”. */
export function wishLine(wish: Wish, resources: readonly string[]): string {
  if (wish.kind === "email") {
    const { to, cc, bcc, subject } = wish.email;
    return "Send " + (subject ? "“" + subject + "”" : "an email") + " to " + people([...to, ...cc, ...bcc]) + "?";
  }
  if (wish.kind === "event") return "Add “" + wish.event.title + "” on " + shortDay(wish.event.start) + " at " + formatTimeOfDay(wish.event.start) + "?";
  if (wish.kind === "draft") return "Send an email it has written?";
  const what = resources.filter((entry) => entry !== "*").map(shown);
  return wish.title.replace(/\?$/, "") + (what.length ? ": " + what.join(", ") : "") + "?";
}