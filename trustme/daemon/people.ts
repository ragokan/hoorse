// The household (INTERFACES.md §2): <root>/daemon/people.json, edited by hand and reread when it changes.
import { readFileSync, statSync } from "node:fs";

export interface Person {
  id: string;
  name: string;
  email?: string;
  /** A file under the daemon home. */
  avatar?: string;
  seesAll: boolean;
  /** Access service-token client ids that act as this person. */
  serviceTokens: string[];
}

export interface PeopleConfig {
  access: { team: string; aud: string[] };
  /** The person behind connections that don't come through the tunnel. */
  local: string;
  people: Person[];
}

const ID = /^[a-z0-9-]{1,32}$/;
const TEAM = /^[a-z0-9-]+\.cloudflareaccess\.com$/;

function record(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error(`people.json: ${what} must be an object`);
  return value as Record<string, unknown>;
}

function strings(value: unknown, what: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || !item))
    throw new Error(`people.json: ${what} must be a list of strings`);
  return value as string[];
}

export function parsePeople(value: unknown): PeopleConfig {
  const root = record(value, "the file");
  const access = record(root.access, "access");
  if (typeof access.team !== "string" || !TEAM.test(access.team))
    throw new Error("people.json: access.team must be <team>.cloudflareaccess.com");
  const aud = strings(access.aud, "access.aud");
  if (aud.length === 0) throw new Error("people.json: access.aud names no application");
  if (!Array.isArray(root.people)) throw new Error("people.json: people must be a list");
  const seen = new Set<string>();
  const people = root.people.map((entry, index) => {
    const row = record(entry, `people[${index}]`);
    if (typeof row.id !== "string" || !ID.test(row.id) || seen.has(row.id))
      throw new Error(`people.json: people[${index}].id must be a new [a-z0-9-]{1,32}`);
    seen.add(row.id);
    if (typeof row.name !== "string" || !row.name)
      throw new Error(`people.json: people[${index}].name is required`);
    const optional = (key: string) => {
      const field = row[key];
      if (field === undefined) return undefined;
      if (typeof field !== "string" || !field)
        throw new Error(`people.json: people[${index}].${key} must be a string`);
      return field;
    };
    const email = optional("email");
    const avatar = optional("avatar");
    if (avatar && (avatar.startsWith("/") || avatar.split("/").includes("..")))
      throw new Error(`people.json: people[${index}].avatar must be a path under the daemon home`);
    return {
      id: row.id,
      name: row.name,
      ...(email ? { email: email.toLowerCase() } : {}),
      ...(avatar ? { avatar } : {}),
      seesAll: row.seesAll === true,
      serviceTokens: strings(row.serviceTokens, `people[${index}].serviceTokens`),
    };
  });
  if (typeof root.local !== "string" || !seen.has(root.local))
    throw new Error("people.json: local must be one of the people");
  return { access: { team: access.team, aud }, local: root.local, people };
}

/** people.json, reread when its modification time or size changes. */
export class People {
  private cached: { key: string; config: PeopleConfig } | undefined;
  constructor(readonly file: string) {}

  current(): PeopleConfig {
    const info = statSync(this.file);
    const key = `${info.mtimeMs}:${info.size}`;
    if (this.cached?.key !== key)
      this.cached = { key, config: parsePeople(JSON.parse(readFileSync(this.file, "utf8"))) };
    return this.cached.config;
  }

  /** Changes whenever people.json does: what derived caches key on. */
  revision(): string {
    this.current();
    return this.cached!.key;
  }

  byId(id: string): Person | undefined {
    return this.current().people.find((person) => person.id === id);
  }

  /** The person behind a daemon principal: `owner` (password or local credential) is the local person. */
  forPrincipal(principalId: string): Person | undefined {
    return this.byId(principalId === "owner" ? this.current().local : principalId);
  }
}
