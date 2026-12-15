// A remote (http/https) Markdown image is requested the moment the engine renders it, and the URL
// can carry anything the message author could read. So it stays a held placeholder naming its host
// until the reader loads that image.
import { signal } from "nsh";

export function isRemoteImageSource(source: string): boolean {
  return /^https?:/i.test(source);
}

/**
 * The host the request goes to, as the URL parser reads it. Null for a URL parsers read
 * differently, such as one with a backslash, whitespace or credentials before the host: the name
 * shown to the reader must be the one every platform's loader requests.
 */
export function remoteImageHost(source: string): string | null {
  if (source.includes("\\") || hasControlOrSpace(source) || !/^https?:\/\/[^/?#@]/i.test(source)) {
    return null;
  }
  try {
    const url = new URL(source);
    return url.username || url.password ? null : url.hostname || null;
  } catch {
    return null;
  }
}

function hasControlOrSpace(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x20 || code === 0x7f) return true;
  }
  return false;
}

// What the reader has loaded, by message (occurrenceKey) and image URL. It lives in memory for the
// session so a message that remounts while the chat scrolls keeps its loaded images, and nothing
// persists: the next launch asks again.
const loaded = signal<ReadonlyMap<string, ReadonlySet<string>>>(new Map());

export function loadRemoteImage(occurrenceKey: string, source: string): void {
  const current = loaded();
  const sources = new Set(current.get(occurrenceKey)).add(source);
  loaded.set(new Map(current).set(occurrenceKey, sources));
}

export function isRemoteImageLoaded(occurrenceKey: string, source: string): boolean {
  return loaded().get(occurrenceKey)?.has(source) ?? false;
}