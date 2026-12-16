import type { Context } from "@opencode/plugin/promise/plugin";

/** Entries per storage page: the size every delegation scan has always asked for. */
const PAGE = 100;

interface ScanOptions {
  /** Checked before each page is requested, so an aborted caller stops paying for history. */
  signal?: AbortSignal;
  /** Entries per page, for a scan that stops after a bounded number of them. */
  limit?: number;
}

/**
 * Every entry under `prefix` in key order, one page at a time. A page is requested only once the
 * previous one is consumed, so a caller that stops early reads no further pages. Storage has no
 * snapshot isolation: a scan sees writes made while it runs, as the loops it replaces always did.
 */
export async function* scanEntries(
  ctx: Pick<Context, "storage">,
  prefix: string,
  { signal, limit = PAGE }: ScanOptions = {},
) {
  let after: string | undefined;
  do {
    signal?.throwIfAborted();
    const page = await ctx.storage.scan({ prefix, after, limit });
    yield* page.entries;
    after = page.next;
  } while (after !== undefined);
}
