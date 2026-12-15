import { locked } from "../runtime/locks.js";

/** Admission takes ancestors before children; archive walks the same native tree order. */
export async function holdAdmission(sessionID: string, signal?: AbortSignal) {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const held = locked(
    `delegation/admission/${sessionID}`,
    async () => {
      entered.resolve();
      await release.promise;
    },
    signal,
  );
  await Promise.race([entered.promise, held]);
  return async () => {
    release.resolve();
    await held.catch((error: unknown) => {
      if (!signal?.aborted || error !== signal.reason) throw error;
    });
  };
}

export function withAdmissions<T>(
  sessionIDs: string[],
  run: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  const unique = [...new Set(sessionIDs)];
  function acquire(index: number): Promise<T> {
    if (index === unique.length) return run();
    return locked(`delegation/admission/${unique[index]}`, () => acquire(index + 1), signal);
  }
  return acquire(0);
}
