// The open chat is acknowledged while it shows: the app
// runs `startReadingSession` for the routed session while the app is actively visible and its host
// connected. Entering the route opens the session once; refocusing the window or reconnecting
// resumes the same entry, which clears only the manual unread mark it found.
import { computed, effect, type JSX, untracked } from "nsh";
import { appActivelyVisible, route } from "../../app";
import { startReadingSession, type Core, type RouteEntry } from "../../core";

/** The routed session as one key: a new key is a new route entry. */
function routedKey(): string | null {
  const r = route();
  return r.kind === "session" ? JSON.stringify([r.hostId, r.sessionId]) : null;
}

/**
 * The registered service (`registerSessionFeature`): renders nothing. The Core is a prop, not
 * the context: a service renders outside the window content, whose Provider swaps on a reload
 * after the new registrations mount, so a context read here would keep the disposed Core.
 */
/** The service registration for a Core (index.ts is not TSX, so the element is made here). */
export function openSessionReadService(core: Core): () => JSX.Element {
  return () => <OpenSessionRead core={core} />;
}

export function OpenSessionRead(props: { core: Core }): JSX.Element {
  const core = props.core;
  const routed = computed(routedKey);
  const opened = computed(() => {
    const key = routed();
    if (!key) return null;
    const [hostId, sessionId] = JSON.parse(key) as [string, string];
    return { hostId, sessionId, entry: {} as RouteEntry };
  });
  effect(() => {
    const current = opened();
    if (!current || !appActivelyVisible()) return;
    const host = core.host(current.hostId);
    if (!host?.connected()) return;
    // Its effects belong to this run: the next one (or the service going away) stops them.
    return untracked(() => startReadingSession(host, current.sessionId, current.entry));
  });
  return <></>;
}