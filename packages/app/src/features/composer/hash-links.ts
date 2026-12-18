// The `#` picks and the links a send adds. A picked item keeps the address it came with; a `#N` typed
// without picking is looked up when the message is sent (`work.resolve`) and linked only when exactly one repository
// of the session's folder has that number. Anything not certain, a slow answer included, goes out as typed.
import type { HashItem } from "@hoorse/protocol/work";
import type { HostStore } from "../../core";
import { hashMentions, insertHashLinks, MAX_HASH_NUMBERS } from "./logic/hash-mention";

/** How long a send waits for the lookup of its typed `#N`s. */
export const HASH_RESOLVE_WAIT_MS = 1500;

const NONE: ReadonlyMap<string, string> = new Map();
/** Per session (or New session draft): the text each pick put in the draft (`#671`, or `owner/repo#671`) and the address it links to. */
const picks = new Map<string, Map<string, string>>();

/** A GitHub address, the only kind a link takes: whatever else the host answered with is not put in a message. */
const isGithubUrl = (url: string) => url.startsWith("https://github.com/") && !/\s/.test(url);

export function hashPicksOf(sessionID: string): ReadonlyMap<string, string> {
  return picks.get(sessionID) ?? NONE;
}

/**
 * Remember a pick and return the text to put in the draft: `#671`, or `owner/repo#671` when the draft already holds a
 * `#671` picked from another repository, so both keep their own address. Picks the text no longer holds are forgotten.
 */
export function pickHash(sessionID: string, item: Pick<HashItem, "repo" | "number" | "url">, text: string): string {
  const mine = picks.get(sessionID) ?? new Map<string, string>();
  for (const token of mine.keys()) if (!text.includes(token)) mine.delete(token);
  const bare = `#${item.number}`;
  const held = mine.get(bare);
  const token = held !== undefined && held !== item.url ? `${item.repo}${bare}` : bare;
  if (isGithubUrl(item.url)) mine.set(token, item.url);
  picks.set(sessionID, mine);
  return token;
}

/** A New session draft's picks go with it to the session it created, so its send links them. */
export function moveHashPicks(from: string, to: string): void {
  const mine = picks.get(from);
  if (!mine) return;
  picks.delete(from);
  picks.set(to, mine);
}

/** A send went out: its picks are spent. */
export function forgetHashPicks(sessionID: string): void {
  picks.delete(sessionID);
}

/** The address of each number that exactly one repository has, from one bounded `work.resolve`; empty on any doubt. */
async function lookUp(host: HostStore, sessionID: string, numbers: number[]): Promise<Map<number, string>> {
  const urls = new Map<number, string>();
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((done) => {
    timer = setTimeout(() => {
      controller.abort();
      done(null);
    }, HASH_RESOLVE_WAIT_MS);
  });
  try {
    const answer = await Promise.race([host.resolveHash(sessionID, numbers.slice(0, MAX_HASH_NUMBERS), { signal: controller.signal }).catch(() => null), late]);
    // A number is a link only when every repository was read: otherwise another may have it too.
    if (answer?.gh === "ok" && answer.complete)
      for (const [key, items] of Object.entries(answer.refs)) if (items.length === 1 && isGithubUrl(items[0]!.url)) urls.set(Number(key), items[0]!.url);
  } finally {
    clearTimeout(timer);
  }
  return urls;
}

/** `text` with each `#N` followed by its address: a pick's own, or the one repository's that has the number. */
export async function linkHashRefs(host: HostStore, sessionID: string, text: string): Promise<string> {
  const mine = hashPicksOf(sessionID);
  const mentions = hashMentions(text, mine);
  if (mentions.length === 0) return text;
  const typed = [...new Set(mentions.filter((mention) => !mine.has(mention.token)).map((mention) => mention.number))];
  const found = typed.length ? await lookUp(host, sessionID, typed) : new Map<number, string>();
  return insertHashLinks(text, mentions, (mention) => mine.get(mention.token) ?? found.get(mention.number));
}