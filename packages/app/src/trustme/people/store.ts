// Per-host Trustme people: one retained read of `trustme.people.list`.
import type { HostStore } from "../../core";
import { ExtResource, HostResources, hostKept, perHost } from "../../core/ext";
import { readPeopleList } from "../agents/rpc";
import type { PeopleListPayload, PersonView } from "./types";

export class TrustmePeopleStore {
  private readonly resource: ExtResource<PeopleListPayload>;
  private readonly binding: HostResources;

  constructor(readonly host: HostStore) {
    this.resource = new ExtResource<PeopleListPayload>(
      "trustme-people",
      async (signal) => {
        const payload = await readPeopleList(host.api, signal);
        // Who the host says is here: what the device kept for anyone else goes.
        if (payload.me) host.setPerson(payload.me);
        return payload;
      },
      hostKept(host, "trustme-people"),
    );
    // People are edited in the daemon's host config; re-read on reconnect and reset only.
    this.binding = new HostResources(host, [this.resource]);
  }

  readonly state = () => this.resource.state();
  readonly data = () => this.resource.data();

  retain(): () => void {
    return this.binding.retain();
  }

  refresh(): Promise<void> {
    return this.resource.refresh();
  }
}

export const trustmePeople = perHost((host: HostStore) => new TrustmePeopleStore(host));

export function personById(payload: PeopleListPayload | undefined, id: string | null | undefined): PersonView | undefined {
  if (!payload || !id) return undefined;
  return payload.people.find((person) => person.id === id);
}

/** The person id a user message's annotation names, or null (an automation turn has none). */
export function messageAuthor(metadata: Record<string, unknown> | undefined): string | null {
  const annotation = metadata?.trustme;
  if (!annotation || typeof annotation !== "object") return null;
  const author = (annotation as { author?: unknown }).author;
  return typeof author === "string" && author.length > 0 ? author : null;
}
