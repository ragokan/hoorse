// A session row warms its session before the press opens it: a press that rests on the row, and the tap
// itself, select the session in its host now, so the session screen starts its rows sooner. Selecting
// opens its timeline (`HostStore.openSession`): it joins
// the event demand, shows the page the device kept for it (from memory, `warmStored`, at once) and reads
// its newest page. The screen's own hold takes over. Opening a phone's sidebar pulls each host's newest
// changed chats (`pullSidebarChats`).
import type { Core, HostStore, SessionTimeline } from "../../core";

/** How long a press or a tap keeps its session selected: until the screen holds it. */
export const WARM_LEASE_MS = 2_000;
/** A press that rests on a row this long is about to open it: a scroll leaves sooner. */
export const PRESS_WARM_DELAY_MS = 80;

const warm = new Map<string, { timeline: SessionTimeline; timer: ReturnType<typeof setTimeout> }>();
let press: ReturnType<typeof setTimeout> | undefined;

/**
 * Selects `sessionID` on `host` now, before its screen does, for {@link WARM_LEASE_MS}; a second warm of it
 * extends it. A kept page shows (`seedKept`) and anything else is read.
 */
export function warmSession(host: HostStore | undefined, sessionID: string): void {
  if (!host) return;
  const key = JSON.stringify([host.id, sessionID]);
  const expire = () =>
    setTimeout(() => {
      warm.get(key)?.timeline.release();
      warm.delete(key);
    }, WARM_LEASE_MS);
  const existing = warm.get(key);
  if (existing) {
    clearTimeout(existing.timer);
    existing.timer = expire();
    return;
  }
  warm.set(key, { timeline: host.openSession(sessionID), timer: expire() });
}

/** A press came down on a session row. */
export function pressSessionRow(host: HostStore | undefined, sessionID: string): void {
  clearTimeout(press);
  press = setTimeout(() => {
    press = undefined;
    warmSession(host, sessionID);
  }, PRESS_WARM_DELAY_MS);
}

/** The press left the row: a tap warms the session itself as it opens it. */
export function releaseSessionRowPress(): void {
  clearTimeout(press);
  press = undefined;
}

/**
 * A phone's sidebar opened: each host reads its newest root
 * chats that changed and reads the stored pages of its newest into memory (`HostStore.pullRoots`).
 */
export function pullSidebarChats(core: Core): void {
  for (const host of core.hosts()) host.pullRoots();
}
