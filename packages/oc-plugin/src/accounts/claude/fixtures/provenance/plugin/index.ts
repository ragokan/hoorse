import { Plugin } from "@opencode/plugin";
import { setup } from "../../../../../index";
import { json } from "../../../../../delegation/values";

export default Plugin.define({
  id: "opencode-improved",
  async setup(ctx) {
    const cleanup = await setup(ctx, {
      rpc: [
        {
          methods: {
            "fixture.provenance.seed": { input: { type: "object" }, output: {} },
            "fixture.provenance.read": { input: { type: "object" }, output: {} },
          },
          handlers: {
            async "fixture.provenance.seed"(input: unknown) {
              const { sessionID } = input as { sessionID: string };
              const chain = { generation: `seeded-spent-chain/${sessionID}`, attempts: 3 };
              await ctx.storage.set(`claude/auto-resume-chain/${sessionID}`, chain);
              return chain;
            },
            async "fixture.provenance.read"(input: unknown) {
              const { sessionID } = input as { sessionID: string };
              return {
                chain: (await ctx.storage.get(`claude/auto-resume-chain/${sessionID}`)) ?? null,
                prompts: (await ctx.storage.get(`fixture/provenance/prompts/${sessionID}`)) ?? [],
              };
            },
          },
        },
      ],
    });
    await ctx.session.hook("prompt", async (event) => {
      const key = `fixture/provenance/prompts/${event.sessionID}`;
      const prompts = ((await ctx.storage.get(key)) ?? []) as unknown[];
      await ctx.storage.set(
        key,
        json([...prompts, { messageID: event.messageID, metadata: event.metadata ?? {} }]),
      );
    });
    return cleanup;
  },
});
