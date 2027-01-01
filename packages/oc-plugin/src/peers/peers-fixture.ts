// Three sessions that can message each other and the peer tools called from one of them, for
// peers.e2e.test.ts (who may message whom) and peer-delivery.e2e.test.ts (what happens to a message).
import { expect } from "bun:test";
import type { Fixture, FixtureOptions } from "../delegation/fixture-service.js";
import type { sharedServices } from "../delegation/shared-service.js";
import { findScriptedCall, messageIDs } from "../delegation/fixture-tools.js";
import { modelRequests, settled } from "../delegation/subagent-fixture.js";
import type { ModelTurn } from "../../test-utils/opencode-model.js";

const modelKeys = { scripted: "turns", worker: "worker", relay: "relay" } as const;
export type Model = keyof typeof modelKeys;

export interface Peer {
  id: string;
  model: Model;
}

export function script(service: Fixture, peer: Peer, ...turns: ModelTurn[]) {
  const index = modelRequests(service, peer.model);
  service[modelKeys[peer.model]].splice(index, turns.length, ...turns);
}

export function prompt(service: Fixture, peer: Peer, text: string) {
  return service.client.session.prompt({ sessionID: peer.id, text });
}

// Tool arguments live in the fake model, never in the fixture's human input. Reusing the
// subagent fixture's script:<args> user prompt would accidentally grant the very authorization
// the negative cases are testing.
export async function invoke(
  service: Fixture,
  caller: Peer,
  name: string,
  args: Record<string, unknown>,
  humanText?: string,
) {
  const { client } = service;
  const input = { sessionID: caller.id };
  const before = await messageIDs(client, caller.id);
  const tool =
    name === "peer_status"
      ? {
          name: "execute",
          args: {
            code: "return await tools.delegation.peer_status(" + JSON.stringify(args) + ");",
          },
        }
      : { name, args };
  script(service, caller, { toolCalls: [tool] }, { text: "Tool turn finished" });
  if (humanText !== undefined) await prompt(service, caller, humanText);
  else
    await client.session.synthetic({
      ...input,
      text: "Run the next scripted fixture step",
      resume: true,
    });
  await settled(service, caller.id);
  const state = findScriptedCall(
    await client.session.context(input),
    before,
    tool.name,
    tool.args,
  )?.state;
  if (!state) throw new Error("Missing recorded tool state: " + name);
  return state;
}

export function output(state: Awaited<ReturnType<typeof invoke>>) {
  expect(state).toMatchObject({ status: "completed" });
  if (state.status !== "completed" || state.content[0]?.type !== "text")
    throw new Error("Missing result");
  return JSON.parse(state.content[0].text);
}

export function refused(state: Awaited<ReturnType<typeof invoke>>, text: string) {
  expect(
    state.status === "error" || (state.status === "completed" && state.metadata?.error === true),
  ).toBe(true);
  expect(JSON.stringify(state)).toContain(text);
}

export function send(
  service: Fixture,
  from: Peer,
  to: Peer,
  message = "Ready",
  humanText?: string,
) {
  return invoke(service, from, "peer_send", { sessionID: to.id, message }, humanText);
}

export function status(service: Fixture, from: Peer, to: Peer, humanText?: string) {
  return invoke(service, from, "peer_status", { sessionID: to.id }, humanText);
}

export function userRows(service: Fixture, peer: Peer) {
  return service.client.message.list({ sessionID: peer.id, type: "user" });
}

/** `fresh`: the case restarts the service, so it gets a boot of its own. */
export function peerSetup(shared: ReturnType<typeof sharedServices>) {
  return async function setup(options?: FixtureOptions, receiverID?: string, fresh = false) {
    const service = await (fresh ? shared.fresh(options) : shared(options));
    const { client } = service;
    const create = async (model: Model, title: string, id?: string) => {
      const session = await client.session.create({
        id,
        location: { directory: service.directory },
        title,
        model: { providerID: "hoorse-test", id: model },
      });
      return { id: session.id, model };
    };
    const a = await create("scripted", "Alice");
    const b = await create("worker", "Bob", receiverID);
    const c = await create("relay", "Charlie");
    return { service, client, a, b, c, create };
  };
}
