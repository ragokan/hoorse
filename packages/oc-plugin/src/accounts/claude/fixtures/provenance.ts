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
import { removeSessions, sharedPool } from "../../../../test-utils/shared-fixture";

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

const answers = (text: string): ModelTurn[] => Array.from({ length: 64 }, () => ({ text }));

export async function provenanceFixture() {
  const turns = answers("Parent finished");
  const worker = answers("Child finished");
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
      /** The fake model as it started. */
      resetModel() {
        model.reset();
        turns.splice(0, turns.length, ...answers("Parent finished"));
        worker.splice(0, worker.length, ...answers("Child finished"));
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

/** `provenanceFixture` on one service a file's cases share; `close` hands it back. */
export function sharedProvenance() {
  const shared = sharedPool<Awaited<ReturnType<typeof provenanceFixture>>, never>({
    start: provenanceFixture,
    close: (fixture) => fixture.close(),
    async reset(fixture) {
      fixture.resetModel();
      await fixture.source.client.location.reload();
    },
    quiesce: (fixture) => removeSessions(fixture.source.client),
  });
  return async () => {
    const fixture = await shared();
    return { ...fixture, close: () => shared.release(fixture) };
  };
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
