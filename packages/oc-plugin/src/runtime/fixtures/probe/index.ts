import { Plugin } from "@opencode/plugin";
import { setup } from "../../../index";
import { locked } from "../../locks";
import { reportProblem, recentProblems } from "../../problems";
import { ownService, OwnServiceError } from "../../own-service";

export default Plugin.define({
  id: "opencode-improved",
  async setup(ctx) {
    return setup(ctx, {
      rpc: [
        {
          methods: {
            "test.increment": { input: { type: "null" }, output: {} },
            "test.counter": { input: { type: "null" }, output: {} },
            "test.problem": { input: { type: "string" }, output: {} },
            "test.problems": { input: { type: "null" }, output: {} },
            "test.service": { input: { type: "null" }, output: {} },
          },
          handlers: {
            "test.increment": () =>
              locked("test/counter", async () => {
                const value = Number((await ctx.storage.get("test/counter")) ?? 0);
                await ctx.storage.set("test/counter", value + 1);
                return {};
              }),
            "test.counter": async () => ({ count: (await ctx.storage.get("test/counter")) ?? 0 }),
            "test.problem": async (input: unknown) => {
              if (typeof input !== "string") throw new Error("Expected a problem code");
              return reportProblem({
                code: input,
                message: `Problem ${input}`,
                directory: ctx.location.directory,
              });
            },
            "test.problems": async () => ({ problems: recentProblems() }),
            "test.service": async () => {
              try {
                const client = await ownService();
                return { version: (await client.server.info()).version, error: null };
              } catch (error) {
                return {
                  version: null,
                  error: error instanceof OwnServiceError ? error.code : "untyped",
                };
              }
            },
          },
        },
      ],
    });
  },
});
