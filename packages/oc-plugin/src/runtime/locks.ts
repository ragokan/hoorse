import { Cause, Effect, Exit, Semaphore } from "effect";

const key = Symbol.for("opencode-improved.locks.v2");
interface Entry {
  semaphore: Semaphore.Semaphore;
  users: number;
}
const globals = globalThis as typeof globalThis & { [key]?: Map<string, Entry> };
const locks = (globals[key] ??= new Map());

/** Background maintenance must not queue behind an in-flight mutation. */
export async function tryLocked<T>(
  name: string,
  run: (signal: AbortSignal) => Promise<T>,
  signal?: AbortSignal,
): Promise<{ value: T } | undefined> {
  signal?.throwIfAborted();
  // Checking and reserving the entry in locked() are synchronous, before its first await.
  if (locks.has(name)) return undefined;
  return locked(name, async (current) => ({ value: await run(current) }), signal);
}

/** Storage has no CAS; every Location and hot reload shares these queues. */
export async function locked<T>(
  name: string,
  run: (signal: AbortSignal) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  const entry = locks.get(name) ?? { semaphore: Semaphore.makeUnsafe(1), users: 0 };
  locks.set(name, entry);
  entry.users++;
  try {
    const exit = await Effect.runPromiseExit<T, unknown>(
      Effect.tryPromise({
        try: (current) => {
          signal?.throwIfAborted();
          return run(signal ?? current);
        },
        catch: (error) => error,
      }).pipe(
        // Native writes can ignore AbortSignal; retain the permit until they settle.
        Effect.uninterruptible,
        entry.semaphore.withPermits(1),
      ),
      { signal },
    );
    if (Exit.isFailure(exit)) {
      if (signal?.aborted && Cause.hasInterruptsOnly(exit.cause)) throw signal.reason;
      throw Cause.squash(exit.cause);
    }
    return exit.value;
  } finally {
    if (--entry.users === 0) locks.delete(name);
  }
}
