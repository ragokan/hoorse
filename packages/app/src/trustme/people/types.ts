// Trustme's people as `trustme.people.list` returns them (INTERFACES.md §2).

export interface PersonView {
  id: string;
  name: string;
  /** A data:image/... URI, at most 96 KB. */
  avatar?: string;
  seesAll: boolean;
}

export interface PeopleListPayload {
  me: string;
  people: PersonView[];
}

/** One person from a list reply, or undefined when the row is malformed. */
export function parsePersonView(value: unknown): PersonView | undefined {
  if (!value || typeof value !== "object") return undefined;
  const row = value as Record<string, unknown>;
  if (typeof row.id !== "string" || !row.id || typeof row.name !== "string") return undefined;
  const avatar = typeof row.avatar === "string" && row.avatar.startsWith("data:image/") ? row.avatar : undefined;
  return {
    id: row.id,
    name: row.name || row.id,
    ...(avatar ? { avatar } : {}),
    seesAll: row.seesAll === true,
  };
}
