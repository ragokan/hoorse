import { join } from "node:path";
import {
  startOpenCode,
  type OpenCodeOptions,
  type OpenCodeService,
} from "../../../../test-utils/opencode";
import { startFakeModel, type ModelTurn } from "../../../../test-utils/opencode-model";
import { callTool } from "../../../delegation/fixture-tools";
import { isRecord, json } from "../../../delegation/values";
import { PoolChain } from "#aot/src/accounts/claude/claude.schema.js";

/** Plain serve with automations, a `worker` Agent on the fake model and the fixture `plugin`. */
function workerOptions(model: ReturnType<typeof startFakeModel>): OpenCodeOptions {
  return {
    plain: {},
    config: {
      ...model.config,
      permissions: [{ action: "*", resource: "*", effect: "allow" }],
      agents: {
        ...model.config.agents,
        general: { disabled: true },
        explore: { disabled: true },
        worker: { mode: "all", model: "hoorse-test/worker" },
      },
      experimental: { subagent_depth: 8 },
    },
    plugins: [{ package: join(import.meta.dir, "provenance", "plugin") }],
  };
}

export async function provenanceFixture() {
  const turns: ModelTurn[] = Array.from({ length: 64 }, () => ({ text: "Parent finished" }));
  const worker: ModelTurn[] = Array.from({ length: 64 }, () => ({ text: "Child finished" }));
  const model = startFakeModel({ turns, scripts: { worker } });
  try {
    const source = await startOpenCode(workerOptions(model));
    return {
      source,
      destination: source,
      model,
      async tool(sessionID: string, name: string, args: Record<string, unknown>) {
        const cursor = model.requests.filter((request) => request.model === "scripted").length;
        turns[cursor] = { toolCalls: [{ name, args }] };
        return callTool(source.client, sessionID, name, args);
      },
      async close() {
        try {
          await source.stop();
        } finally {
          await model.stop();
        }
      },
    };
  } catch (error) {
    await model.stop();
    throw error;
  }
}

/** Calls this plugin's RPC in the service's own Location. */
export async function pluginRPC(
  service: Pick<OpenCodeService, "client" | "directory">,
  method: string,
  input: Record<string, unknown> = {},
) {
  return (
    await service.client.rpc.call({
      rpcID: "opencode-improved",
      method,
      input: json(input),
      location: { directory: service.directory },
    })
  ).output;
}

export interface ProvenanceState {
  chain: { generation: string; attempts: number };
  prompts: { messageID: string; metadata: Record<string, unknown> }[];
}

function isProvenanceState(value: unknown): value is ProvenanceState {
  return (
    isRecord(value) &&
    PoolChain.allows(value.chain) &&
    Array.isArray(value.prompts) &&
    value.prompts.every(
      (prompt) =>
        isRecord(prompt) && typeof prompt.messageID === "string" && isRecord(prompt.metadata),
    )
  );
}

export async function provenanceState(service: OpenCodeService, sessionID: string) {
  const state = await pluginRPC(service, "fixture.provenance.read", { sessionID });
  if (!isProvenanceState(state)) throw new Error("Invalid fixture provenance state");
  return state;
}
