import type { Plugin } from "@opencode/plugin";
import type { Context } from "@opencode/plugin/promise/plugin";
import type { Schema } from "effect";
import { standIn } from "../../../test-utils/stand-in";

/**
 * Plugin storage over `data`. Values are cloned in and out, and `scan` pages in key order with an
 * `after` cursor, as native storage does.
 */
export function memoryStorage(data = new Map<string, unknown>()): Context["storage"] {
  // Native storage is JSON on the wire: a field set to undefined is gone when the value is read.
  function read(key: string): Schema.Json | undefined {
    const value = data.get(key);
    return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
  }
  return {
    get: async (key) => read(key),
    set: async (key, value) => {
      data.set(key, structuredClone(value));
    },
    remove: async (key) => {
      data.delete(key);
    },
    scan: async ({ prefix, after, limit = 100 }) => {
      const keys = [...data.keys()]
        .filter((key) => key.startsWith(prefix) && (after === undefined || key > after))
        .sort();
      const page = keys.slice(0, limit);
      return {
        entries: page.map((key) => ({ key, value: read(key)! })),
        ...(keys.length > limit ? { next: page.at(-1) } : {}),
      };
    },
  };
}

/** A plugin context whose only service is `memoryStorage(data)`. */
export function memoryContext(data = new Map<string, unknown>()): Plugin.Context {
  return standIn<Plugin.Context>({ storage: memoryStorage(data) });
}
