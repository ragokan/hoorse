// Adapts the app's framework-free models (`getSnapshot`/`getState` + `subscribe`: the Agent,
// MCP, automation and project edit forms, the MCP action tracker) to a tracked nsh signal.
import { cleanup, signal, type Accessor } from "nsh";

export interface ExternalStore<T> {
  getSnapshot?: () => T;
  getState?: () => T;
  subscribe(listener: () => void): () => void;
}

/** A signal following `store`; `dispose` unsubscribes. */
export function storeSignal<T>(store: ExternalStore<T>): { value: Accessor<T>; dispose(): void } {
  const read = () => (store.getSnapshot ? store.getSnapshot() : store.getState!());
  const value = signal<T>(read(), { equals: (a, b) => a === b });
  const stop = store.subscribe(() => value.set(read()));
  return { value: () => value(), dispose: stop };
}

/** `storeSignal` unsubscribed when the calling component unmounts. Call it in a component body. */
export function useStoreSignal<T>(store: ExternalStore<T>): Accessor<T> {
  const { value, dispose } = storeSignal(store);
  cleanup(dispose);
  return value;
}
