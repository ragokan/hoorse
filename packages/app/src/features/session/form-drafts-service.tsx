// A removed host drops its question drafts (the source SessionDraftsProvider in session/drafts.tsx
// clears a removed host's form drafts as its hosts list loses it). The registered service
// (registerSessionFeature) watches the Core's hosts for the app's life and clears each departed
// host's drafts; the store, the settle and the slots live in timeline/cards/form-drafts.ts.
import { effect, type JSX } from "nsh";
import type { Core } from "../../core";
import { formDrafts } from "../timeline/cards/form-drafts";

/** The service registration for a Core (index.ts is not TSX, so the element is made here). */
export function formDraftHostsService(core: Core): () => JSX.Element {
  return () => <FormDraftHosts core={core} />;
}

export function FormDraftHosts(props: { core: Core }): JSX.Element {
  let known: string[] | null = null;
  effect(() => {
    const ids = props.core.hosts().map((host) => host.id);
    if (known) for (const id of known) if (!ids.includes(id)) formDrafts.clearHost(id);
    known = ids;
  });
  return <></>;
}
