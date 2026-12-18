import { expect } from "bun:test";
import { Database } from "bun:sqlite";
import { join } from "node:path";
import type { ModelTurn } from "../../test-utils/opencode-model.js";
import type { Fixture } from "./fixture-service.js";
import { callRPC, record } from "./fixture-rpc.js";
import { memoryContext } from "../runtime/fixtures/storage.js";
import { currentEdges, edges } from "./state.js";
import { eventually, reported } from "../../test-utils/fixtures";
import { findScriptedCall, messageIDs, scriptedCall, scriptedState } from "./fixture-tools.js";

/** Script the next model turn of a fixture Agent's model, whichever turn that is. */
export function scriptNext(service: Fixture, model: "worker" | "relay", turn: ModelTurn) {
  const script = service[model];
  script[service.model.requests.filter((request) => request.model === model).length] = turn;
}

/** A scripted model turn that makes one tool call. */
export const toolTurn = (name: string, args: Record<string, unknown>) => ({
  toolCalls: [{ name, args }],
});

export function modelRequests(service: Fixture, model: string) {
  return service.model.requests.filter((request) => request.model === model).length;
}

const pluginPrefix = `plugin:${Buffer.from("opencode-improved", "utf16le").swap16().toString("hex")}:`;

/** Write plugin storage rows into the fixture's database; call between `stopForRestart` and `restart`. */
export function seedPluginRows(service: Fixture, rows: Record<string, unknown>) {
  using db = new Database(join(service.root, "opencode.db"));
  const now = Date.now();
  for (const [key, value] of Object.entries(rows))
    db.run("INSERT INTO kv (key, value, time_created, time_updated) VALUES (?, ?, ?, ?)", [
      pluginPrefix + key,
      JSON.stringify(value),
      now,
      now,
    ]);
}

export const rootSession = (service: Fixture) =>
  service.client.session.create({ location: { directory: service.directory } });

export const archivedAt = async (service: Fixture, sessionID: string) =>
  (await service.client.session.get({ sessionID })).time.archived;

export const inspect = async (service: Fixture, sessionID: string, scope?: "local") =>
  record(
    await callRPC(service, "sessions.inspect_archive", { sessionID, ...(scope && { scope }) }),
  );

/** Archive at the tree revision an earlier `inspect` returned. */
export const archive = (
  service: Fixture,
  sessionID: string,
  inspected: Record<string, unknown>,
  scope?: "local",
) =>
  callRPC(service, "sessions.archive", {
    sessionID,
    ...(scope && { scope }),
    expectedTreeRevision: inspected.expectedTreeRevision,
  });

export const archiveTree = async (service: Fixture, sessionID: string) =>
  archive(service, sessionID, await inspect(service, sessionID));

/** The plugin's reported problems with `code`. Start the service with `problems: true`. */
export async function problems(service: Fixture, code: string) {
  const info = await reported(service.client, service.directory);
  return info.problems.filter((problem) => problem.code === code);
}

/** Shell job arguments that run until the test calls `release`: no timing, no guess. */
export function holdingJob(service: Fixture, name: string) {
  const release = join(service.directory, `release-${name}`);
  return {
    release: () => Bun.write(release, "go"),
    args: {
      command: `while [ ! -f '${release}' ]; do sleep 0.1; done`,
      description: `Hold ${name}`,
      background: true,
    },
  };
}

export async function runningJobs(service: Fixture, sessionID: string) {
  return (await service.client.experimental.job.list({ sessionID })).filter(
    (job) => job.status === "running",
  );
}

/** Idle to `session.active`, yet a job still runs for the session: the state job proofs guard. */
export async function expectIdleWithJob(service: Fixture, sessionID: string) {
  expect(Object.keys(await service.client.session.active())).toEqual([]);
  expect(await runningJobs(service, sessionID)).toHaveLength(1);
}

/** Native session IDs that currently hold an execution. */
export async function activeIDs(service: Fixture) {
  return Object.keys(await service.client.session.active());
}

export async function childrenOf(service: Fixture, parentID: string) {
  return (await service.client.session.list({ parentID })).data;
}

/** The one child of `parentID` whose title matches; fails loudly rather than guessing. */
export async function childTitled(service: Fixture, parentID: string, title: string) {
  const found = (await childrenOf(service, parentID)).filter((child) => child.title === title);
  if (found.length !== 1)
    throw new Error(`Expected one child titled ${title}, found ${found.length}`);
  return found[0]!;
}

/** The plugin's recorded delegation edges (all of them, or those touching `sessionIDs`), read from its storage rows. */
export async function edgeListing(service: Fixture, sessionIDs?: string[]) {
  const rows = new Map<string, unknown>();
  {
    using db = new Database(join(service.root, "opencode.db"), { readonly: true });
    for (const row of db
      .query<{ key: string; value: string }, [string]>(
        "SELECT key, value FROM kv WHERE instr(key, ?) = 1",
      )
      .all(`${pluginPrefix}delegation/`))
      rows.set(row.key.slice(pluginPrefix.length), JSON.parse(row.value));
  }
  const ctx = memoryContext(rows);
  const snapshot = await edges(ctx);
  const selected = snapshot.filter(
    (edge) =>
      sessionIDs === undefined ||
      sessionIDs.includes(edge.parentSessionID) ||
      sessionIDs.includes(edge.sessionID),
  );
  const current = new Set(
    snapshot.length === 0
      ? []
      : (await currentEdges(ctx, snapshot)).map((edge) => edge.operationID),
  );
  const listed = selected.map((edge) => record(edge));
  return {
    edges: listed,
    current: listed.filter((edge) => current.has(String(edge.operationID))),
    currentOperationIDs: selected.map((edge) => edge.operationID).filter((id) => current.has(id)),
  };
}

/** Completion notices (synthetic `subagent` messages) a parent holds, oldest first, delivered or queued. */
export async function completionNotices(service: Fixture, parentID: string, childID?: string) {
  // `message.list` is newest first; notices are returned oldest first, still-queued ones last.
  const delivered = (
    await service.client.message.list({ sessionID: parentID, type: "synthetic" })
  ).data.toSorted((a, b) => a.time.created - b.time.created);
  const waiting = await service.client.session.inbox.list({ sessionID: parentID });
  const found = new Map<
    string,
    { state: unknown; childID: unknown; hostID: unknown; text: string }
  >();
  for (const message of delivered)
    if (message.type === "synthetic" && message.metadata?.source === "subagent")
      found.set(message.id, {
        state: message.metadata.state,
        childID: message.metadata.childID,
        hostID: message.metadata.hostID,
        text: message.text,
      });
  for (const item of waiting)
    if (item.type === "synthetic" && item.payload.metadata?.source === "subagent")
      found.set(item.id, {
        state: item.payload.metadata.state,
        childID: item.payload.metadata.childID,
        hostID: item.payload.metadata.hostID,
        text: item.payload.text,
      });
  return [...found.values()].filter(
    (notice) => childID === undefined || notice.childID === childID,
  );
}

/** Wait until a session's execution (and so the whole fake-model turn) has stopped. */
export async function settled(service: Fixture, sessionID: string) {
  await service.client.experimental.session.wait({ sessionID });
  await eventually(async () => {
    if ((await activeIDs(service)).includes(sessionID)) throw new Error("Still active");
  });
}

/**
 * Make `sessionID` (whose model is `model`) call a tool once, as `callTool` does for the default
 * parent model. The fixture scripts only the default model; this scripts the named one.
 */
export async function callToolAs(
  service: Fixture,
  sessionID: string,
  model: "worker" | "relay",
  name: string,
  input: unknown,
) {
  scriptNext(service, model, { toolCalls: [scriptedCall(name, input)] });
  service[model][modelRequests(service, model) + 1] = { text: `${model} finished` };
  const before = await messageIDs(service.client, sessionID);
  await service.client.session.prompt({ sessionID, text: "Call the tool." });
  await service.client.experimental.session.wait({ sessionID });
  const history = await service.client.session.context({ sessionID });
  const part = findScriptedCall(history, before, name, input);
  if (part === undefined) throw new Error(JSON.stringify(history));
  return scriptedState(name, part.state);
}

/** The text of every tool result or error the session's `name` calls produced. */
export async function toolStates(service: Fixture, sessionID: string, name: string) {
  const history = await service.client.session.context({ sessionID });
  return history.flatMap((message) =>
    message.type === "assistant"
      ? message.content.flatMap((part) =>
          part.type === "tool" && part.name === name ? [part.state] : [],
        )
      : [],
  );
}
