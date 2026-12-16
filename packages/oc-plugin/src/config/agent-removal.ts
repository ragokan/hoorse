import type { AgentInfo } from "@opencode/client";
import { Agent, type Plugin } from "@opencode/plugin";
import { homedir } from "node:os";
import path from "node:path";
import { expandDocuments, type nativeDocuments } from "./read";
import { modelName, object } from "./values";

export type BaseAgents = ReadonlyMap<string, AgentInfo>;
type Documents = Awaited<ReturnType<typeof expandDocuments>>;
export interface AgentRemovalSnapshot {
  catalog: AgentInfo[];
  documents: Documents;
}

export async function observeBaseAgents(ctx: Plugin.Context) {
  let base: BaseAgents = new Map();
  // OpenCode registers built-in agents before external plugins, then applies config sources.
  // Copy the base rows: the config transform mutates the editor after this callback.
  await ctx.agent.transform((editor) => {
    base = new Map(editor.list().map((agent) => [agent.id, structuredClone(agent)]));
  });
  return () => base;
}

const fields = ["description", "system", "mode", "hidden", "color", "steps"] as const;

function project(agent: AgentInfo) {
  return {
    ...Object.fromEntries(fields.map((key) => [key, agent[key]])),
    model: modelName(agent.model),
    headers: agent.request.headers,
    body: agent.request.body,
    permissions: agent.permissions,
  };
}

function rules(value: unknown) {
  if (!Array.isArray(value)) return [];
  const home = homedir();
  return value.map((rule: AgentInfo["permissions"][number]) => {
    if (!["external_directory", "read", "edit"].includes(rule.action)) return rule;
    const resource = rule.resource;
    if (resource === "~") return { ...rule, resource: home };
    return resource.startsWith("~/") || resource.startsWith("~\\")
      ? { ...rule, resource: path.join(home, resource.slice(2)) }
      : rule;
  });
}

function configuredAgent(id: string, builtin: AgentInfo | undefined, documents: Documents) {
  const permissions = documents.flatMap(({ info }) => rules(info.permissions));
  const start = (agent: AgentInfo) => ({
    ...project(agent),
    headers: { ...agent.request.headers },
    body: { ...agent.request.body },
    permissions: [...agent.permissions, ...permissions],
  });
  let expected = builtin && start(builtin);
  for (const { info } of documents) {
    if (!object(info.agents) || !Object.hasOwn(info.agents, id)) continue;
    const agent = info.agents[id];
    if (!object(agent)) continue;
    if (agent.disabled === true) {
      expected = undefined;
      continue;
    }
    expected ??= start(Agent.Info.default(Agent.ID.make(id)));
    for (const key of fields) if (agent[key] !== undefined) Reflect.set(expected, key, agent[key]);
    if (agent.model !== undefined) expected.model = modelName(agent.model);
    if (object(agent.request)) {
      Object.assign(expected.headers, agent.request.headers);
      Object.assign(expected.body, agent.request.body);
    }
    expected.permissions.push(...rules(agent.permissions));
  }
  return expected;
}

export async function removedAgentsApplied(
  catalog: AgentInfo[],
  removed: ReadonlySet<string>,
  entries: Awaited<ReturnType<typeof nativeDocuments>>,
  base: BaseAgents,
  before: AgentRemovalSnapshot,
) {
  const documents = await expandDocuments(entries);
  for (const id of removed) {
    const expected = configuredAgent(id, base.get(id), documents);
    const current = catalog.find((agent) => agent.id === id);
    if (!expected || !current) {
      if (Boolean(expected) !== Boolean(current)) return false;
      continue;
    }
    const { permissions, ...actual } = project(current);
    const { permissions: expectedRules, ...restored } = expected;
    if (!Bun.deepEquals(actual, restored, true)) return false;
    // Later native transforms (e.g. Browser) append rules. Ignore that suffix
    // if config rules were unchanged; otherwise preserve the suffix from before the edit.
    if (!Bun.deepEquals(permissions.slice(0, expectedRules.length), expectedRules, true))
      return false;
    const oldRules = configuredAgent(id, base.get(id), before.documents)?.permissions;
    const oldCatalogRules = before.catalog.find((agent) => agent.id === id)?.permissions;
    if (oldRules && oldCatalogRules && !Bun.deepEquals(oldRules, expectedRules, true)) {
      if (!Bun.deepEquals(oldCatalogRules.slice(0, oldRules.length), oldRules, true)) return false;
      if (
        !Bun.deepEquals(
          permissions.slice(expectedRules.length),
          oldCatalogRules.slice(oldRules.length),
          true,
        )
      )
        return false;
    }
  }
  return true;
}
