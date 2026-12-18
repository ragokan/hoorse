// The 03 Sessions board's model (PLAN-v2 §1.4): which sessions show, the GitHub items each links (its Work links
// and the refs in its title), the refs to read with `board.items`, and the column each session places in. Pure.
import { BOARD, type BoardItem } from "@hoorse/protocol/board";
import type { LinkKind, WorkNeed } from "@hoorse/protocol/work";

export type SessionColumn = "working" | "needs" | "waiting" | "merged" | "unlinked";

/** The columns in screen order (the mockup's); placement checks them in its own order (`placeSession`). */
export const SESSION_COLUMNS: readonly SessionColumn[] = ["working", "needs", "waiting", "merged", "unlinked"];

export const SESSION_COLUMN_TITLES: Record<SessionColumn, string> = {
  working: "Working",
  needs: "Needs you",
  waiting: "Waiting",
  merged: "Merged, archive?",
  unlinked: "Not linked",
};

/** Show unlinked lists at most this many idle sessions without a link, updated within UNLINKED_WITHIN_MS. */
export const UNLINKED_MAX = 30;
export const UNLINKED_WITHIN_MS = 7 * 86_400_000;

/** One root session as the board reads it from the device's catalog and the session's Work record. */
export interface SessionInput {
  hostId: string;
  sessionId: string;
  title: string;
  folder: string;
  /** Epoch ms of the last update. */
  updated: number;
  /** Busy or retrying. */
  running: boolean;
  /** Waiting for a pending permission or form, as the sidebar's status shows it. */
  asking: boolean;
  /** Open Work needs, oldest first. */
  needs: readonly WorkNeed[];
  /** The Work record's links. */
  links: readonly { ref: string; kind: LinkKind; title: string }[];
  /** The folder's repositories from `board.folders` (lower-cased); undefined until read. */
  repos?: readonly string[];
}

export interface SessionLink {
  /** Canonical `owner/repo#123`. */
  ref: string;
  /** Lower-cased ref: the `board.items` key. */
  key: string;
  number: number;
  /** Absent for a title ref until `board.items` answers. */
  kind?: LinkKind;
  /** The item's title once read, else the title at link time (empty for a title ref). */
  title: string;
  /** Found in the session title, not linked yet ("From the title"). */
  fromTitle: boolean;
  /** The item: undefined until read, null when GitHub has none. */
  item?: BoardItem | null;
}

export interface SessionCard {
  session: SessionInput;
  column: SessionColumn;
  links: SessionLink[];
  /** Waiting: what the session waits on ("Approved · waiting to merge"). */
  waitsOn?: string;
}

/** Whether a repository's owner is one the Board lists (`boardOwnerAllowed` once the host sets owners). */
export type OwnerAllowed = (repo: string) => boolean;
const ANY_OWNER: OwnerAllowed = () => true;

const QUALIFIED = /(^|[^\w./-])([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)#([1-9]\d{0,6})(?=$|[^\w])/g;
const BARE = /(^|[^\w/#&-])#([1-9]\d{0,6})(?=$|[^\w])/g;

const repoOf = (ref: string) => ref.slice(0, ref.lastIndexOf("#"));
const numberOf = (ref: string) => Number(ref.slice(ref.lastIndexOf("#") + 1));

/**
 * The refs in a session title that its record doesn't link: `owner/repo#123` as written, and a bare `#123` in the one
 * repository its folder holds (none when the folder holds several, or isn't read yet). Distinct, in title order.
 */
export function titleRefs(title: string, repos: readonly string[] | undefined, linked: ReadonlySet<string>): string[] {
  const found: { at: number; ref: string }[] = [];
  for (const match of title.matchAll(QUALIFIED)) found.push({ at: match.index + match[1]!.length, ref: `${match[2]}#${match[3]}` });
  if (repos?.length === 1) for (const match of title.matchAll(BARE)) found.push({ at: match.index + match[1]!.length, ref: `${repos[0]}#${match[2]}` });
  const seen = new Set(linked);
  const out: string[] = [];
  for (const { ref } of found.sort((a, b) => a.at - b.at)) {
    const key = ref.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(ref);
  }
  return out;
}

/** A session's links: its record's, then its title's, without those outside the Board's owners; each with its item when read. */
export function sessionLinks(
  session: SessionInput,
  items: Readonly<Record<string, BoardItem | null>> | null = null,
  allowed: OwnerAllowed = ANY_OWNER,
): SessionLink[] {
  const linked = new Set(session.links.map((link) => link.ref.toLowerCase()));
  const all = [
    ...session.links.map((link) => ({ ref: link.ref, kind: link.kind as LinkKind | undefined, title: link.title, fromTitle: false })),
    ...titleRefs(session.title, session.repos, linked).map((ref) => ({ ref, kind: undefined, title: "", fromTitle: true })),
  ];
  return all
    .filter((link) => allowed(repoOf(link.ref)))
    .map((link) => {
      const key = link.ref.toLowerCase();
      const out: SessionLink = { ...link, key, number: numberOf(link.ref) };
      if (!out.kind) delete out.kind;
      if (items && key in items) {
        const item = items[key] ?? null;
        out.item = item;
        if (item) {
          out.kind = item.kind;
          out.title = item.title;
        }
      }
      return out;
    });
}

/**
 * Which sessions the board shows: running, linked or asking for you (open needs, a permission or a form), and with Show
 * unlinked the newest other idle unlinked ones of the week.
 */
function shown(sessions: readonly SessionInput[], allowed: OwnerAllowed, showUnlinked: boolean, now: number) {
  const out: { session: SessionInput; links: SessionLink[] }[] = [];
  const idle: { session: SessionInput; links: SessionLink[] }[] = [];
  for (const session of sessions) {
    const links = sessionLinks(session, null, allowed);
    if (session.running || links.length > 0 || session.needs.length > 0 || session.asking) out.push({ session, links });
    else if (showUnlinked && now - session.updated < UNLINKED_WITHIN_MS) idle.push({ session, links });
  }
  idle.sort((a, b) => b.session.updated - a.session.updated);
  return [...out, ...idle.slice(0, UNLINKED_MAX)];
}

/**
 * The refs one `board.items` read asks for: every shown session's links, newest session first, at most refsMax,
 * then sorted, so the same sessions give the same request (and the plugin's cache key).
 */
export function boardItemRefs(sessions: readonly SessionInput[], allowed: OwnerAllowed = ANY_OWNER, now = Date.now()): string[] {
  const refs = new Map<string, string>();
  const newest = shown(sessions, allowed, false, now).sort((a, b) => b.session.updated - a.session.updated);
  for (const { links } of newest)
    for (const link of links) {
      if (refs.size >= BOARD.refsMax) break;
      if (!refs.has(link.key)) refs.set(link.key, link.ref);
    }
  return [...refs.values()].sort((a, b) => (a.toLowerCase() < b.toLowerCase() ? -1 : 1));
}

const isOpen = (item: BoardItem | null | undefined) => item?.state === "open" || item?.state === "draft";
const isClosed = (item: BoardItem | null | undefined) => item?.state === "merged" || item?.state === "closed";

/**
 * The column of one session; the first rule wins: Needs you (open needs, or a pending permission or form), Working
 * (running), Merged (linked, and every linked item merged or closed: a link not read, or that GitHub has none of,
 * blocks it), Waiting (any other linked session), Not linked.
 */
export function placeSession(session: SessionInput, links: readonly SessionLink[]): SessionColumn {
  if (session.needs.length > 0 || session.asking) return "needs";
  if (session.running) return "working";
  if (links.length === 0) return "unlinked";
  if (links.every((link) => isClosed(link.item))) return "merged";
  return "waiting";
}

function names(logins: readonly string[]): string {
  if (logins.length <= 2) return logins.join(" and ");
  return `${logins[0]} and ${logins.length - 1} more`;
}

/** What a Waiting session waits on: its first open linked pull request, else its first open linked issue. */
export function waitsOnText(links: readonly SessionLink[]): string | undefined {
  const open = links.map((link) => link.item).filter(isOpen) as BoardItem[];
  const pull = open.find((item) => item.kind === "pr");
  if (pull) {
    if (pull.state === "draft") return "Draft pull request";
    if (pull.review === "changes") return "Changes requested";
    if (pull.review === "approved") return "Approved · waiting to merge";
    if (pull.requested?.length) return `Review required · requested from ${names(pull.requested)}`;
    return pull.review === "required" ? "Review required" : "No review yet";
  }
  const issue = open.find((item) => item.kind === "issue");
  if (!issue) return undefined;
  const closing = issue.closedBy?.find((ref) => ref.state === "open" || ref.state === "draft");
  if (!closing) return "Issue open, no pull request";
  if (closing.review === "changes") return "Changes requested";
  if (closing.review === "approved") return "Approved · waiting to merge";
  return "No review yet";
}

export type SessionColumns = Record<SessionColumn, SessionCard[]>;

/** Every shown session placed in its column, newest update first. `items` is null before the first `board.items` answer. */
export function placeSessions(
  sessions: readonly SessionInput[],
  items: Readonly<Record<string, BoardItem | null>> | null,
  options: { showUnlinked: boolean; now?: number; allowed?: OwnerAllowed },
): SessionColumns {
  const allowed = options.allowed ?? ANY_OWNER;
  const columns: SessionColumns = { working: [], needs: [], waiting: [], merged: [], unlinked: [] };
  for (const { session } of shown(sessions, allowed, options.showUnlinked, options.now ?? Date.now())) {
    const links = sessionLinks(session, items, allowed);
    const column = placeSession(session, links);
    const card: SessionCard = { session, column, links };
    if (column === "waiting") {
      const waitsOn = waitsOnText(links);
      if (waitsOn) card.waitsOn = waitsOn;
    }
    columns[column].push(card);
  }
  for (const list of Object.values(columns)) list.sort((a, b) => b.session.updated - a.session.updated);
  return columns;
}

/** Mark done resolves the session's open needs; a pending permission or form is answered in the session (Open only). */
export function canMarkDone(session: SessionInput): boolean {
  return session.needs.length > 0 && !session.asking;
}