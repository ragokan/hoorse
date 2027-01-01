import { Plugin } from "@opencode/plugin";

export default Plugin.define({
  id: "catalog-probe",
  async setup(ctx) {
    await ctx.rpc.register(
      {
        id: "catalog-probe",
        methods: {
          catalog: { input: { type: "null" }, output: {} },
          reloadTools: { input: { type: "null" }, output: {} },
          reloadAgents: { input: { type: "null" }, output: {} },
        },
        events: {},
      },
      {
        async catalog() {
          const tools = await ctx.tool.list();
          return {
            tools: tools.map(({ id, name, description, options }) => ({
              id,
              name,
              description,
              options: options === undefined ? null : JSON.parse(JSON.stringify(options)),
            })),
            agents: (await ctx.agent.list()).data,
            commands: (await ctx.command.list()).data,
          };
        },
        async reloadTools() {
          await ctx.tool.reload();
          return null;
        },
        async reloadAgents() {
          await ctx.agent.reload();
          return null;
        },
      },
    );
  },
});
