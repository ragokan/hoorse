export default {
  id: "hoorse-websearch-fixture",
  async setup(ctx) {
    await ctx.websearch.transform((editor) => {
      editor.add({
        id: "exa",
        name: "Fixture Exa",
        async execute() {
          return [{ url: "https://example.test/result", title: "Fixture result", time: {} }];
        },
      });
    });
  },
};
