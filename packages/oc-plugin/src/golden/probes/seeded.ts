import type { JsonValue } from "@opencode/client";
import { memoryContext } from "../../runtime/fixtures/storage";
import { storage } from "../probe";

// Storage validation would drop mutations such as infinite counters and undefined fields
// before the parser under test sees them.
export function seededContext(key: string, value: JsonValue | undefined) {
  const fake = storage({ [key]: value });
  const ctx = memoryContext(fake.data);
  const get = ctx.storage.get;
  Object.assign(ctx.storage, {
    get: async (name: string) =>
      name === key && fake.writes.length === 0 ? structuredClone(value) : get(name),
    set: fake.storage.set,
    remove: fake.storage.remove,
  } satisfies Pick<typeof ctx.storage, "get" | "set" | "remove">);
  return { ctx, writes: fake.writes };
}
