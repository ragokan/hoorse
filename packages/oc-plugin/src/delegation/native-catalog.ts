import type { SessionInfo } from "@opencode/client";
import type { OwnServiceClient } from "../runtime/own-service.js";

/**
 * Every native session of one archive state, in one flat paginated read that omits `parentID` so
 * children are included, or only the children of `parentID`. A caller that treats absence as proof
 * must have consumed every page, so a failed or aborted read rejects rather than returning what it
 * had. `beforePage` runs before each page is requested.
 */
export async function readCatalog(
  client: OwnServiceClient,
  archived: boolean,
  signal: AbortSignal | undefined,
  each: (session: SessionInfo) => void,
  { parentID, beforePage }: { parentID?: string; beforePage?: () => void } = {},
) {
  let cursor: string | undefined;
  do {
    signal?.throwIfAborted();
    beforePage?.();
    const page = await client.session.list({ parentID, archived, limit: 100, cursor }, { signal });
    page.data.forEach(each);
    cursor = page.cursor.next ?? undefined;
  } while (cursor !== undefined);
}
