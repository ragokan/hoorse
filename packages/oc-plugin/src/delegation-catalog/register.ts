import type { Plugin } from "@opencode/plugin";
import type { RpcContribution } from "../index";
import type { Info } from "@opencode/plugin/promise/tool";
import { registerChildQuestions } from "../delegation/questions.js";
import { delegationCodeMode, delegationNamespace } from "../delegation/code-mode.js";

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
    const models = editor.get("opencode_models");
    // Declared once, and only when a Code Mode tool of this namespace is contributed.
    if (
      models !== undefined ||
      delegation.tools.some((tool) => tool.options?.namespace === delegationNamespace.name)
    )
      editor.namespace(delegationNamespace);
    if (models !== undefined) {
      // Native update preserves namespaces; remove/add moves the native tool into ours.
      editor.remove(models.id);
      editor.add({
        ...models,
        options: delegationCodeMode(models.options?.permission ?? models.name),
      });
    }
    for (const tool of delegation.tools) editor.add(tool);
  });
  return { close: await registerChildQuestions(ctx) };
}
