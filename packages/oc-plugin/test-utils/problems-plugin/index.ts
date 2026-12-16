import { Plugin } from "@opencode/plugin";

const read = (name: string): unknown[] =>
  Reflect.get(globalThis, Symbol.for(`opencode-improved.${name}.v2`)) ?? [];

/**
 * Lets an e2e test read the problems and diagnostics opencode-improved reported in this OpenCode
 * process. The plugin keeps them in memory only; load this beside it.
 */
export default Plugin.define({
  id: "test-problems",
  async setup(ctx) {
    await ctx.rpc.register(
      {
        id: "test-problems",
        methods: { list: { input: { type: "null" }, output: {} } },
        events: {},
      },
      { list: async () => ({ problems: read("problems"), diagnostics: read("diagnostics") }) },
    );
  },
});
