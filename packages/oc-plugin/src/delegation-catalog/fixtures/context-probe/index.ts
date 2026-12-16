import { Plugin } from "@opencode/plugin";

/** A Code Mode tool that reports the call context it receives. */
export default Plugin.define({
  id: "context-probe",
  async setup(ctx) {
    await ctx.tool.hook("execute.before", (event) => {
      if (event.info?.name === "context")
        event.input = Object.assign({}, event.input, { beforeCodeMode: event.codemode });
    });
    await ctx.tool.hook("execute.after", (event) => {
      if (event.info?.name === "context" && event.status === "completed") {
        const content = event.result.content;
        const text = typeof content === "string" ? content : content?.[0];
        if (typeof text !== "string" && text?.type !== "text") return;
        const result = JSON.parse(typeof text === "string" ? text : text.text);
        event.result = {
          ...event.result,
          content: JSON.stringify({ ...result, afterCodeMode: event.codemode }),
        };
      }
    });
    await ctx.tool.transform((editor) => {
      editor.namespace({ name: "probe", description: "Reports the context of each call." });
      editor.add({
        name: "context",
        description: "Report the call context.",
        input: { type: "object", additionalProperties: true },
        options: { codemode: true, namespace: "probe" },
        async execute(input: unknown, context) {
          return {
            content: JSON.stringify({
              id: context.id,
              messageID: context.messageID,
              sessionID: context.sessionID,
              agent: context.agent,
              input,
            }),
          };
        },
      });
    });
  },
});
