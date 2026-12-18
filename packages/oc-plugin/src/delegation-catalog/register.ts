import type { Plugin } from "@opencode/plugin";
import type { RpcContribution } from "../index";
import type { Info } from "@opencode/plugin/promise/tool";
import { registerChildQuestions } from "../delegation/questions.js";
import { delegationNamespace } from "../delegation/code-mode.js";

export interface DelegationCatalog {
  wrap(original: Info): Info;
  tools: readonly Info[];
  close?: Plugin.Cleanup;
  rpc?: RpcContribution;
}

export async function registerDelegationCatalog(
  ctx: Plugin.Context,
  delegation: DelegationCatalog,
) {
  await ctx.tool.transform((editor) => {
    const native = editor.get("subagent");
    if (!native) throw new Error("OpenCode 2.2.6 native subagent tool is unavailable");
    // Capture this replay's executor so reloads never wrap an earlier wrapper.
    const wrapped = delegation.wrap(native);
    editor.update("subagent", (tool) => {
      tool.description = `opencode-improved: ${wrapped.description}`;
      tool.input = wrapped.input;
      tool.output = wrapped.output;
      tool.options = wrapped.options;
      tool.execute = wrapped.execute;
    });
    // Declared once, and only when a Code Mode tool of this namespace is contributed.
    if (delegation.tools.some((tool) => tool.options?.namespace === delegationNamespace.name))
      editor.namespace(delegationNamespace);
    // OpenCode's own docs send agents to `tools.opencode.models`, so it stays in that namespace
    // (an update keeps it there); it only loses its place in the catalog, like the other rarely
    // used delegation tools, and is reached through `search`.
    const models = editor.get("opencode_models");
    if (models !== undefined)
      editor.update(models.id, (tool) => {
        tool.options = { ...tool.options, codemode: { pinned: false } };
      });
    for (const tool of delegation.tools) editor.add(tool);
  });
  return { close: await registerChildQuestions(ctx) };
}
