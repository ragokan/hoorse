// Trustme's people as `trustme.people.list` returns them.
import { isRecord } from "@hoorse/protocol/guards";
import type { PersonView } from "@hoorse/protocol/trustme/views";

export type { PersonView };

export interface PeopleListPayload {
  me: string;
  people: PersonView[];
}

/** One person from a list reply, or undefined when the row is malformed. */
export function parsePersonView(row: unknown): PersonView | undefined {
  if (!isRecord(row) || typeof row.id !== "string" || !row.id || typeof row.name !== "string") return undefined;
  const avatar = typeof row.avatar === "string" && row.avatar.startsWith("data:image/") ? row.avatar : undefined;
  return {
    id: row.id,
    name: row.name || row.id,
    ...(avatar ? { avatar } : {}),
  };
}
