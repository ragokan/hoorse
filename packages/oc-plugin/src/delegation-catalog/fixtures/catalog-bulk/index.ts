import { Plugin } from "@opencode/plugin";

/** Many bulky, unpinned Code Mode tools: enough to push the catalog past its inline budget. */
export default Plugin.define({
  id: "catalog-bulk",
  async setup(ctx) {
    await ctx.tool.transform((editor) => {
      editor.namespace({ name: "bulk", description: "Bystander tools that fill the catalog." });
      for (let index = 0; index < 40; index++)
        editor.add({
          name: `filler_${index}`,
          description: `Filler tool ${index}. ${"It does nothing useful and only takes space in the catalog. ".repeat(6)}`,
          input: {
            type: "object",
            properties: Object.fromEntries(
              Array.from({ length: 6 }, (_, field) => [
                `field_${field}`,
                { type: "string", description: "A described field that adds to the signature." },
              ]),
            ),
            additionalProperties: false,
          },
          options: { codemode: true, namespace: "bulk" },
          async execute() {
            return { content: "filled" };
          },
        });
    });
  },
});
