import { vi } from "bun:test";

export { waitFor } from "hoorse-oc-plugin/test-utils/bun";

/** Bun 1.5's own: runs each due timer and the work it starts. @types/bun 1.4.4 does not declare it yet. */
export const advanceTimersByTimeAsync = (milliseconds: number): Promise<unknown> =>
  (
    vi as typeof vi & { advanceTimersByTimeAsync(milliseconds: number): Promise<unknown> }
  ).advanceTimersByTimeAsync(milliseconds);
