type Listener<Args extends unknown[]> = (...args: Args) => void;

export interface ListenerSet<Args extends unknown[] = []> {
  /** A stable function: pass it straight to `useSyncExternalStore`. */
  readonly subscribe: (listener: Listener<Args>) => () => void;
  /** Calls every listener in subscription order, including ones added during the call. */
  readonly notify: (...args: Args) => void;
  readonly size: number;
  /** Drops every listener without running `last`. */
  readonly clear: () => void;
}

/**
 * The listener half of a hand-built observable store. `first` runs after a listener joins an empty
 * set and `last` after a removal leaves it empty, so a store can start and stop its source.
 * `first` can notify the listener that started it.
 */
export function createListenerSet<Args extends unknown[] = []>(lifecycle?: {
  first?(): void;
  last?(): void;
}): ListenerSet<Args> {
  const listeners = new Set<Listener<Args>>();
  return {
    subscribe: (listener) => {
      const wasEmpty = listeners.size === 0;
      listeners.add(listener);
      if (wasEmpty) lifecycle?.first?.();
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) lifecycle?.last?.();
      };
    },
    notify: (...args) => {
      for (const listener of listeners) listener(...args);
    },
    get size() {
      return listeners.size;
    },
    clear: () => {
      listeners.clear();
    },
  };
}
