import { Plugin } from "@opencode/plugin";
import { resolve } from "node:path";

// OpenCode evaluates a plugin again by dropping its files from `require.cache`, so every evaluation of the plugin's
// source is another entry there. Loads beside the plugin, whose module is imported before any setup runs.
const key = Symbol.for("test.module-count");
const globals = globalThis as typeof globalThis & {
  [key]?: { modules: Set<unknown>; setups: number };
};
const source = resolve(import.meta.dir, "../../../index.ts");

export default Plugin.define({
  id: "test-module-count",
  async setup(ctx) {
    const count = (globals[key] ??= { modules: new Set(), setups: 0 });
    count.modules.add(require.cache[source]);
    count.setups++;
    await ctx.rpc.register(
      {
        id: "test-module-count",
        methods: { read: { input: { type: "null" }, output: {} } },
        events: {},
      },
      {
        read: async () => ({
          loaded: require.cache[source] !== undefined,
          modules: count.modules.size,
          setups: count.setups,
        }),
      },
    );
  },
});
