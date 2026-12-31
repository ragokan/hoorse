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
  /** The formatted version, which most mail apps show in place of `body`. */
  formatted?: Formatted;
  /** The message it answers; the tool has its id and nothing of what it says. */
  replyTo?: string;
}
export interface Formatted {
  /** It is `body` with plain formatting and nothing else; otherwise the exact text has to be read. */
  same: boolean;
  words: string;
  /** The addresses found in it: where a link, form or frame leads, and what is loaded as a picture. A browser may find more. */
  links: string[];
  pictures: string[];
}
export interface Event {
  title: string;
  start: Date;
  /** "Thursday 7 January", with the year when it is not this year's. */
  day: string;
  /** "14:00 to 16:00", and the last day when it ends on another. */
  time: string;
  /** Said when the times are not the reader's clock, or were written on another one. */
  zone?: string;
  /** The place whose clock `time` is on, when that is not the reader's. */
  elsewhere?: string;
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
/** Drawn as nothing, or as a blank, and left alone elsewhere in the app: soft hyphen, fillers, invisible operators, tags. */
const UNSEEN = /[\u00AD\u034F\u115F\u1160\u17B4\u17B5\u180B-\u180F\u2061-\u2064\u206A-\u206F\u2800\u3164\uFFA0\u{E0000}-\u{E0FFF}]/gu;
/** What emoji and some scripts are made of, and no address needs. */
const JOINERS = /[\u200C\u200D\uFE00-\uFE0F]/g;
const named = (text: string, characters: RegExp) => text.replace(characters, (character) => "<U+" + character.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0") + ">");
/** A request's own text with everything in it that would not be seen written out. */
export const reveal = (text: string) => named(showHiddenCharacters(text), UNSEEN);
const shown = (value: string) => reveal(value).trim();
const shownAddress = (value: string) => named(shown(value), JOINERS);
const isText = (value: unknown): value is string | undefined => value === undefined || typeof value === "string";
const isTexts = (value: unknown): value is string[] | undefined => value === undefined || (Array.isArray(value) && value.every((entry) => typeof entry === "string"));

export function parseAddress(value: string): Address {
  const text = shownAddress(value);
  const [, before, address] = /^([^<>]*)<([^<>]+)>$/.exec(text) ?? [];
  const name = before?.trim().replace(/^"|"$/g, "").trim();
  if (address) return name ? { name, address } : { address };
  const local = /^([a-z]+(?:[._-][a-z]+)*)@[^@\s]+$/i.exec(text)?.[1];
  return local ? { name: local.split(/[._-]/).map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(" "), address: text } : { address: text };
}

/** "Jo, Priya and 8 others": the first few by name, the rest counted, nobody left out. */
export function people(addresses: readonly Address[], most = 3): string {
  const names = addresses.map((entry) => entry.name ?? entry.address);
  return names.length <= most ? listed(names) : listed([...names.slice(0, most - 1), names.length - most + 1 + " others"]);
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const decoded = (text: string) =>
  text.replace(/&(?:#(\d+)|#x([\da-f]+)|(\w+));/gi, (all, code: string | undefined, hex: string | undefined, name: string | undefined) => {
    if (name) return ENTITIES[name] ?? all;
    const point = code ? Number(code) : parseInt(hex!, 16);
    return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : all;
  });
const folded = (text: string) => text.replace(/\s+/g, " ").trim();
/** The only tags a formatted version may have, bare, to count as the same email. */
const PLAIN_TAG = /<\/?(?:p|br|div|b|strong|i|em|u|ul|ol|li)\s*\/?>/gi;
const LINE_TAG = /^(?:p|br|div|li|ul|ol|tr|table|h\d|title|head|body|form|button|option)$/i;
// These run over text of any length, in the sidebar too: none may look again at what it has read.
const TAG = /<(\/?)([a-z!?][^\s>/]*)([^>]*)(?:>|$)/gi;
const ATTRIBUTE = /([^\s/=]+)(?:\s*=\s*(?:"([^"]*)"?|'([^']*)'?|(\S+)))?/g;
const ADDRESS = /<([a-z!?][^\s>/]*)|\b(href|src|action|formaction|data|cite|ping|background|poster|srcset|imagesrcset)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi;
const CSS_ADDRESS = /url\(([^()]*)\)/gi;
const MARKUP = /<style\b[\s\S]*?(?:<\/style\s*>|$)|<[^>]*(?:>|$)/gi;
/** What is left in the markup: a style's @import and image-set(), a meta refresh. The names of formats are no addresses. */
const LOOSE_ADDRESS = /https?:\/\/(?!www\.w3\.org\/)[^\s"'<>()]+/gi;

/** The words of an HTML email line by line, with each link's address right after the link's own words. */
function formattedWords(html: string): string {
  let link = "";
  const leave = () => (link ? " (" + link + ")" : "");
  const text = html
    .replace(/<!--(?:-?>|[\s\S]*?(?:--!?>|$))/g, "")
    .replace(/<(style|script)\b[\s\S]*?(?:<\/\1\s*>|$)/gi, "")
    .replace(/[ \t\r\n]+/g, " ")
    .replace(TAG, (_all, end: string, name: string, rest: string) => {
      if (!/^a$/i.test(name)) return LINE_TAG.test(name) ? "\n" : "";
      const address = leave();
      const href = end ? undefined : [...rest.matchAll(ATTRIBUTE)].find((attribute) => /^(?:xlink:)?href$/i.test(attribute[1]!));
      link = (href?.[2] ?? href?.[3] ?? href?.[4] ?? "").trim();
      return address;
    });
  return decoded(text + leave())
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .join("\n");
}

/** Reads an HTML email without a browser: it can show less than one would, so only bare formatting counts as `same`. */
function readFormatted(html: string, body: string): Formatted {
  const words = formattedWords(html);
  const same = !/[<>]/.test(html.replace(PLAIN_TAG, "")) && folded(words) === folded(body);
  const links = new Set<string>();
  const pictures = new Set<string>();
  const found = (list: Set<string>, value: string) => {
    const address = shownAddress(value);
    if (address) list.add(address);
    return " ";
  };
  let tag = "";
  const rest = html.replace(ADDRESS, (all, open: string | undefined, name: string | undefined, double: string | undefined, single: string | undefined, plain: string | undefined) => {
    if (open) {
      tag = open;
      return all;
    }
    const drawn = /^(?:background|poster|srcset|imagesrcset)$/i.test(name!) || /^(?:img|source|picture|image)$/i.test(tag);
    return found(drawn ? pictures : links, decoded(double ?? single ?? plain ?? ""));
  });
  const css = decoded(rest).replace(CSS_ADDRESS, (_all, address: string) => found(pictures, address.trim().replace(/^["']|["']$/g, "")));
  for (const [address] of (css.match(MARKUP) ?? []).join(" ").matchAll(LOOSE_ADDRESS)) found(links, address);
  return { same, words: shown(words), links: [...links], pictures: [...pictures] };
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
    ...(htmlBody ? { formatted: readFormatted(htmlBody, body ?? "") } : {}),
    ...(replyToMessageId ? { replyTo: shown(replyToMessageId) } : {}),
  };
}

const RFC3339 = /^(\d{4})-(\d\d)-(\d\d)[Tt ](\d\d):(\d\d)(?::\d\d(?:\.\d+)?)?(Z|z|[+-]\d\d:\d\d)?$/;

interface WrittenTime {
  /** On the reader's clock when it says its offset, else as written. */
  at: Date;
  /** "14:00 +03:00" when it says its offset: the time zone beside it does not move it. */
  offset?: string;
  /** Its offset is not the reader's own at that time. */
  moved: boolean;
}
function readTime(value: unknown): WrittenTime | undefined {
  const match = typeof value === "string" ? RFC3339.exec(value.trim()) : null;
  if (!match) return undefined;
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const wall = new Date(year, month - 1, day, hour, minute);
  // The digits must be a real day and time: "2027-02-30" would roll over to March.
  if (wall.getMonth() !== month - 1 || wall.getDate() !== day || wall.getHours() !== hour) return undefined;
  if (match[6] === undefined) return { at: wall, moved: false };
  const at = new Date((value as string).trim().replace(" ", "T"));
  if (Number.isNaN(at.getTime())) return undefined;
  return { at, offset: match[4] + ":" + match[5] + " " + (/z/i.test(match[6]) ? "UTC" : match[6]), moved: at.getTime() !== wall.getTime() };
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
  // One time fixed by its offset and the other left to a time zone: their distance is not known here.
  if (!start || !end || !start.offset !== !end.offset || (calendarId !== undefined && !calendarId.trim())) return undefined;
  const sameDay = start.at.toDateString() === end.at.toDateString();
  const foreign = timeZone && timeZone !== deviceZone() ? zoneName(timeZone) : undefined;
  const elsewhere = start.offset ? undefined : foreign;
  const zone = start.offset
    ? [(start.moved || end.moved) && "It is written as " + start.offset + " to " + end.offset + ".", foreign && "The event’s own time zone is " + foreign + "."].filter(Boolean)
    : [];
  return {
    title: shown(summary),
    start: start.at,
    day: dayWords(start.at, now),
    time: formatTimeOfDay(start.at) + " to " + formatTimeOfDay(end.at) + (sameDay ? "" : " on " + dayWords(end.at, now)),
    ...(elsewhere ? { elsewhere, zone: "Time in " + elsewhere + (deviceZone() ? ", not on your clock." : ".") } : zone.length ? { zone: "On your clock. " + zone.join(" ") } : {}),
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
  return reveal([request.action, ...lines].join("\n"));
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
  if (wish.kind === "event") return "Add “" + wish.event.title + "” on " + shortDay(wish.event.start) + " at " + formatTimeOfDay(wish.event.start) + (wish.event.elsewhere ? ", " + wish.event.elsewhere + " time" : "") + "?";
  if (wish.kind === "draft") return "Send an email it has written?";
  const what = resources.filter((entry) => entry !== "*").map(shown);
  return wish.title.replace(/\?$/, "") + (what.length ? ": " + what.join(", ") : "") + "?";
}