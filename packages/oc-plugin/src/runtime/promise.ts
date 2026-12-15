export { scopedPromise } from "cc-proxy/control";

/** Join started native Promises before returning any sibling failure. */
export async function joined<const T extends readonly unknown[]>(
  pending: T,
  signal?: AbortSignal,
): Promise<{ -readonly [K in keyof T]: Awaited<T[K]> }> {
  const settled = await Promise.allSettled(pending);
  const errors: unknown[] = settled.flatMap((result) =>
    result.status === "rejected" ? [result.reason] : [],
  );
  if (errors.length) throwFailures(errors, signal);
  return Promise.all(pending);
}

function throwFailures(errors: unknown[], signal?: AbortSignal): never {
  const failures = errors.filter(
    (error) =>
      !signal?.aborted ||
      (error !== signal.reason && !(error instanceof Error && error.name === "AbortError")),
  );
  if (failures.length > 1) throw new AggregateError(failures, "Plugin work failed");
  if (failures.length) throw failures[0];
  signal?.throwIfAborted();
  throw errors[0];
}
