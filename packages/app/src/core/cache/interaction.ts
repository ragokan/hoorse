// The user's touches and scrolls (app runtime/interaction.ts): the phone preload (preload.ts) reads
// nothing while they happen and stops a read in flight. The app shell reports them with
// `noteInteraction()` from its root touch and scroll handlers.
let last = -Infinity;
const listeners = new Set<() => void>();

/** The user touched or scrolled the app now. */
export function noteInteraction(): void {
  last = Date.now();
  for (const listener of [...listeners]) listener();
}

/** When the user last touched or scrolled the app (-Infinity before the first). */
export function lastInteraction(): number {
  return last;
}

/** Calls the listener on each of the user's touches; returns its stop. */
export function onInteraction(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}