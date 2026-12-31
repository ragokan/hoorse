import type { SessionInfo } from "@opencode/client";
import { makeClient, type OwnServiceClient } from "../runtime/own-service.js";
import { isRecord } from "../shared/record.js";

type Overrides<T> = {
  [K in keyof T]?: T[K] extends (...args: infer A) => unknown
    ? (...args: A) => unknown
    : Overrides<T[K]>;
};

/** What native throws for a session it does not have; the plugin reads only the tag. */
export function missing(tag = "SessionNotFoundError") {
  return Object.assign(new Error("missing"), { _tag: tag });
}

function override(target: object, values: object) {
  for (const [key, value] of Object.entries(values)) {
    const current: unknown = Reflect.get(target, key);
    if (isRecord(value) && isRecord(current)) override(current, value);
    else Reflect.set(target, key, value);
  }
}

/**
 * The own service over `sessions`: idle, with nothing pending, no job and no automation. A test
 * overrides the calls it exercises; one that is neither here nor overridden fails to connect.
 */
export function fakeClient(
  sessions: ReadonlyMap<string, SessionInfo>,
  overrides: Overrides<OwnServiceClient> = {},
): OwnServiceClient {
  const client = makeClient({ url: "http://127.0.0.1:1" });
  const none = async () => [];
  const defaults: Overrides<OwnServiceClient> = {
    session: {
      get: async ({ sessionID }) => {
        const session = sessions.get(sessionID);
        if (!session) throw missing();
        return structuredClone(session);
      },
      list: async ({ parentID, archived, cursor, limit = 100 } = {}) => {
        const rows = [...sessions.values()].filter(
          (session) =>
            (parentID === undefined || session.parentID === parentID) &&
            (archived === undefined || (session.time.archived !== undefined) === archived),
        );
        const start = Number(cursor ?? 0);
        const end = start + limit;
        return {
          data: structuredClone(rows.slice(start, end)),
          cursor: { next: end < rows.length ? String(end) : null },
        };
      },
      active: async () => ({}),
      context: none,
      form: { list: none },
      inbox: { list: none },
      interrupt: async () => ({ interrupted: false }),
    },
    permission: { list: none },
    experimental: { job: { list: none }, automation: { list: none } },
  };
  override(client, defaults);
  override(client, overrides);
  return client;
}
