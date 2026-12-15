/**
 * The golden harness: every parser of outside input, called through the function its callers
 * use. `data/*.json` holds the outcomes captured from the hand-written parsers before ArkType;
 * the validators that replaced them must reproduce each one, error text included.
 */
export interface Probe {
  cases(): Array<[string, unknown]>;
  run(input: unknown): unknown;
}

/** `ok <json>` or `throws <class>: <message> (<code>)`, one line per outcome. */
export async function outcome(run: () => unknown): Promise<string> {
  try {
    const value = await run();
    return "ok " + (value === undefined ? "undefined" : JSON.stringify(value));
  } catch (error) {
    if (!(error instanceof Error)) return "throws " + String(error);
    const code =
      "code" in error && typeof error.code === "string" && error.code !== error.message
        ? ` (${error.code})`
        : "";
    return `throws ${error.constructor.name}: ${error.message}${code}`;
  }
}

/** Plugin storage holding one value per key, recording each write. */
export function storage(values: Record<string, unknown> = {}) {
  const data = new Map(Object.entries(structuredClone(values)));
  const writes: Array<[string, unknown]> = [];
  return {
    writes,
    data,
    storage: {
      get: async (key: string) => structuredClone(data.get(key)),
      set: async (key: string, value: unknown) => {
        writes.push([key, structuredClone(value)]);
        data.set(key, structuredClone(value));
      },
      remove: async (key: string) => {
        writes.push([key, undefined]);
        data.delete(key);
      },
      list: async (prefix = "") => [...data.keys()].filter((key) => key.startsWith(prefix)).sort(),
    },
  };
}
