import { expect, test } from "bun:test";
import type { ModelTurn } from "../../test-utils/opencode-model.js";
import { type Fixture } from "./fixture-service.js";
import { sharedServices } from "./shared-service.js";
import { callTool } from "./fixture-tools.js";
import { record, toolValue } from "./fixture-rpc.js";
import { eventually } from "../../test-utils/fixtures";
import { string } from "./values.js";
import { delegationNamespace } from "./code-mode.js";
import { childTitled, edgeListing, modelRequests, rootSession } from "./subagent-fixture.js";

const shared = sharedServices();

/** Listed in the catalog with their signatures. */
const pinnedTools = ["subagent_status", "subagent_wait"];
/** Left to `search`: the catalog names their namespace and nothing more. */
const searchedTools = ["peer_status", "subagent_list", "subagent_cancel", "subagent_archive"];
const delegationTools = [...pinnedTools, ...searchedTools];
const directTools = ["subagent", "subagent_send", "peer_send"];

function deny(action: string) {
  return {
    mode: "all" as const,
    model: "hoorse-test/scripted",
    permissions: [{ action, resource: "*", effect: "deny" as const }],
  };
}

/** Runs one scripted parent turn and returns what the model was sent for it. */
async function ask(service: Fixture, sessionID: string, turns: ModelTurn[]) {
  const index = modelRequests(service, "scripted");
  turns.forEach((turn, offset) => {
    service.turns[index + offset] = turn;
  });
  await service.client.session.prompt({ sessionID, text: "Go" });
  await service.client.experimental.session.wait({ sessionID });
  const body = record(
    service.model.requests.filter((request) => request.model === "scripted")[index].body,
  );
  if (!Array.isArray(body.tools)) throw new Error("Expected model tools");
  const tools = body.tools.map((tool: unknown) => {
    const fn = record(record(tool).function);
    if (typeof fn.name !== "string") throw new Error("Expected tool name");
    return { name: fn.name, description: fn.description, parameters: fn.parameters };
  });
  return {
    direct: tools.map((tool) => tool.name),
    described: new Map(tools.map((tool) => [tool.name, tool])),
    // The Code Mode catalog is part of the system instructions, not of the tool list.
    instructions: JSON.stringify(body.messages),
  };
}

function firstLocal(value: unknown) {
  const { local } = record(value);
  if (!Array.isArray(local)) throw new Error("Expected local sessions");
  return record(local[0]);
}

function nestedCalls(state: Awaited<ReturnType<typeof callTool>>) {
  if (state.status !== "completed") throw new Error("Expected a completed execute call");
  const calls = state.metadata?.toolCalls;
  return Array.isArray(calls) ? calls.map(record) : [];
}

function json(state: Awaited<ReturnType<typeof callTool>>) {
  if (state.status !== "completed" || state.content[0]?.type !== "text")
    throw new Error("Expected a completed execute call with text");
  return record(JSON.parse(state.content[0].text));
}

test("delegation reads are Code Mode only, beside OpenCode's own fetch and web search", async () => {
  const service = await shared();
  const web = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("hello web") });
  try {
    const parent = await rootSession(service);
    const launched = await callTool(service.client, parent.id, "subagent", {
      agent: "worker",
      description: "Code Mode child",
      prompt: "Finish",
      group: "cm",
    });
    expect(launched.status).toBe("completed");
    const child = (await service.client.session.list({ parentID: parent.id })).data[0];
    await service.client.experimental.session.wait({ sessionID: child.id });

    // The model is sent the action tools and `execute`, and a catalog that lists the two tools it
    // needs to wait for a child and names the namespace of the rest.
    const sent = await ask(service, parent.id, [{ text: "Nothing to run" }]);
    for (const name of [...directTools, "execute", "websearch"])
      expect(sent.direct).toContain(name);
    for (const name of [...delegationTools, "models"]) {
      expect(sent.direct).not.toContain(name);
      expect(sent.direct).not.toContain(`delegation_${name}`);
    }
    for (const name of pinnedTools)
      expect(sent.instructions).toContain(`tools.delegation.${name}(`);
    for (const name of [...searchedTools, "models"])
      expect(sent.instructions).not.toContain(`tools.delegation.${name}(`);
    expect(sent.instructions).not.toContain("tools.opencode.models(");
    expect(sent.instructions).toContain("(more: search)");
    expect(sent.instructions).not.toContain("tools.delegation.subagent_send(");
    expect(sent.instructions).not.toContain("tools.web.");
    // The launch tool's guidance names the call inside `execute` and the fallback direct tools.
    const launchGuidance = sent.described.get("subagent")!.description;
    expect(launchGuidance).toContain("Inside execute, call tools.delegation.subagent_wait");
    expect(launchGuidance).toContain(
      "delegation_subagent_wait or delegation_subagent_status when execute is unavailable",
    );
    expect(sent.instructions).toContain(delegationNamespace.description);

    const read = await callTool(service.client, parent.id, "execute", {
      code: `const [list, status] = await Promise.all([
        tools.delegation.subagent_list({}),
        tools.delegation.subagent_status({ sessionID: ${JSON.stringify(child.id)} }),
      ]);
      return JSON.stringify({ list: JSON.parse(list), status: JSON.parse(status) });`,
    });
    const result = json(read);
    expect(firstLocal(result.list).id).toBe(child.id);
    expect(record(record(result.status).session).id).toBe(child.id);
    const page = await callTool(service.client, parent.id, "execute", {
      code: `return await (await fetch(${JSON.stringify(web.url.toString())})).text();`,
    });
    expect(page.status === "completed" && page.content).toContainEqual({
      type: "text",
      text: "hello web",
    });
    // Hoorse summarizes an `execute` row from these names, e.g. "delegation.subagent_list +1".
    expect(
      nestedCalls(read)
        .map((call) => string(call.tool, "tool"))
        .toSorted(),
    ).toEqual(["delegation.subagent_list", "delegation.subagent_status"]);

    // A wait settles through the same path.
    const waited = await callTool(service.client, parent.id, "execute", {
      code: 'return await tools.delegation.subagent_wait({ group: "cm" });',
    });
    const settled = json(waited);
    expect(settled).toMatchObject({ group: "cm", status: "completed" });
    expect(
      nestedCalls(waited)
        .map((call) => string(call.tool, "tool"))
        .toSorted(),
    ).toEqual(["delegation.subagent_wait"]);
    expect(nestedCalls(waited).every((call) => call.status === "completed")).toBe(true);

    // A refusal inside the script still names the tool it reached, for the row summary.
    const refused = await callTool(service.client, parent.id, "execute", {
      code: 'return await tools.delegation.subagent_status({ sessionID: "ses_unrelated" });',
    });
    expect(refused.status).toBe("completed");
    if (refused.status !== "completed") throw new Error("unreachable");
    expect(refused.metadata?.error).toBe(true);
    expect(nestedCalls(refused)).toEqual([
      expect.objectContaining({ tool: "delegation.subagent_status", status: "error" }),
    ]);
  } finally {
    await web.stop(true);
    await shared.release(service);
  }
}, 90_000);

test("the tools left out of the catalog are found with search and called by the path it returns", async () => {
  const service = await shared({ subagentDepth: 1 });
  try {
    const parent = await rootSession(service);
    await callTool(service.client, parent.id, "subagent", {
      agent: "worker",
      description: "Searched",
      prompt: "Finish",
    });
    const child = await childTitled(service, parent.id, "Searched");
    await service.client.experimental.session.wait({ sessionID: child.id });

    // What an agent does when the catalog says "(more: search)": ask for the namespace.
    const searched = json(
      await callTool(service.client, parent.id, "execute", {
        code: `const delegation = await search({ namespace: "delegation" });
          const opencode = await search({ namespace: "opencode", query: "models" });
          return JSON.stringify({
            delegation: delegation.items.map((item) => item.path),
            models: opencode.items.map((item) => item.path),
          });`,
      }),
    );
    const found = searched.delegation;
    for (const name of delegationTools) expect(found).toContain(`tools.delegation.${name}`);
    // `models` is where OpenCode's own docs say it is, not moved into the delegation namespace.
    expect(found).not.toContain("tools.delegation.models");
    expect(searched.models).toContain("tools.opencode.models");

    // Each tool is then called by the path search returned, nothing else.
    const byPath = (path: string) => `at(${JSON.stringify(path)})`;
    const used = await callTool(service.client, parent.id, "execute", {
      code: `const at = (path) => path.split(".").slice(1).reduce((target, key) => target[key], tools);
        const target = { sessionID: ${JSON.stringify(child.id)} };
        const listed = JSON.parse(await ${byPath("tools.delegation.subagent_list")}({}));
        const peer = JSON.parse(await ${byPath("tools.delegation.peer_status")}(target));
        const cancelled = JSON.parse(await ${byPath("tools.delegation.subagent_cancel")}(target));
        const inspected = JSON.parse(await ${byPath("tools.delegation.subagent_archive")}(target));
        const archived = JSON.parse(await ${byPath("tools.delegation.subagent_archive")}({
          ...target,
          expectedTreeRevision: inspected.expectedTreeRevision,
        }));
        const models = await ${byPath("tools.opencode.models")}({});
        return JSON.stringify({ listed, peer, cancelled, archived, models });`,
    });
    const result = json(used);
    expect(firstLocal(result.listed).id).toBe(child.id);
    expect(record(result.peer).sessionID).toBe(child.id);
    expect(result.cancelled).toEqual({ status: "interrupted", sessionIDs: [child.id] });
    expect(result.archived).toEqual({ status: "archived", sessionIDs: [child.id] });
    // The native tool answers a structured value, not JSON text.
    expect(Array.isArray(record(result.models).providers)).toBe(true);
    expect(
      nestedCalls(used)
        .map((call) => string(call.tool, "tool"))
        .toSorted(),
    ).toEqual([
      "delegation.peer_status",
      "delegation.subagent_archive",
      "delegation.subagent_archive",
      "delegation.subagent_cancel",
      "delegation.subagent_list",
      "opencode.models",
    ]);
    expect(nestedCalls(used).every((call) => call.status === "completed")).toBe(true);
    expect((await service.client.session.get({ sessionID: child.id })).time.archived).toBeDefined();
  } finally {
    await shared.release(service);
  }
}, 90_000);

test.each([
  { depth: 1, name: "a subagent that cannot launch one", keeps: false },
  { depth: 2, name: "a subagent that can still launch one", keeps: true },
])(
  "subagent_send is listed for a root, and for $name only if it has the subagent tool",
  async ({ depth, keeps }) => {
    const service = await shared({ subagentDepth: depth });
    try {
      const parent = await rootSession(service);
      const root = await ask(service, parent.id, [{ text: "Nothing to run" }]);
      for (const name of ["subagent", "subagent_send", "peer_send", "question"])
        expect(root.direct).toContain(name);

      const child = await service.client.session.create({ parentID: parent.id });
      const before = modelRequests(service, "scripted");
      const sent = await ask(service, child.id, [{ text: "Nothing to run" }]);
      // The child finishing wakes its parent for one more scripted request, a moment after the child's own wait
      // returns. Take that turn first: the forced call below is staged at the index of the next request, and a
      // parent turn still to come would use it (Beta 36's CI run: the child got the plain text and no call).
      await eventually(async () =>
        expect(modelRequests(service, "scripted")).toBeGreaterThan(before + 1),
      );
      await service.client.experimental.session.wait({ sessionID: parent.id });
      expect(sent.direct.includes("subagent")).toBe(keeps);
      expect(sent.direct.includes("subagent_send")).toBe(keeps);
      // However it is hidden, the way back to its parent stays: the question tool, the final reply,
      // and peer_send for answering a peer that wrote first.
      for (const name of ["peer_send", "question", "execute"]) expect(sent.direct).toContain(name);
      if (!keeps) {
        expect(sent.instructions).not.toContain("subagent_send");
        // A forced call is refused by OpenCode before the tool runs.
        const forced = await callTool(service.client, child.id, "subagent_send", {
          sessionID: parent.id,
          prompt: "From the child",
        });
        expect(forced.status).toBe("error");
        expect(JSON.stringify(forced)).toContain(
          "Tool is not available for this request: subagent_send",
        );
      }
    } finally {
      await shared.release(service);
    }
  },
  90_000,
);

test("denying execute lists the same tools directly, and denying a tool removes only that tool", async () => {
  const service = await shared({
    agents: {
      noexec: deny("execute"),
      nowait: deny("subagent_wait"),
      noweb: deny("websearch"),
    },
  });
  try {
    const session = (agent: string) =>
      service.client.session.create({ agent, location: { directory: service.directory } });

    // Without Code Mode OpenCode lists its tools directly, under their namespaced names.
    const fallback = await session("noexec");
    const direct = await ask(service, fallback.id, [
      { toolCalls: [{ name: "delegation_subagent_list", args: {} }] },
      { text: "Listed" },
    ]);
    expect(direct.direct).not.toContain("execute");
    expect(direct.direct).toContain("peer_send");
    for (const name of delegationTools) expect(direct.direct).toContain(`delegation_${name}`);
    // `models` keeps the native namespace it was never moved out of.
    expect(direct.direct).toContain("opencode_models");
    expect(direct.direct).not.toContain("delegation_models");
    expect(direct.direct).toContain("websearch");
    expect(direct.instructions).not.toContain("tools.delegation.");
    // Listed directly, the launch tool still says what to call: the name each has now, and the
    // Code Mode spelling other text and the skill use. It says so once; wait and status don't repeat it.
    const launch = direct.described.get("subagent")!.description;
    expect(launch).toContain("tools.delegation.subagent_wait or tools.delegation.subagent_status");
    expect(launch).toContain(
      "delegation_subagent_wait or delegation_subagent_status when execute is unavailable",
    );
    for (const name of ["delegation_subagent_wait", "delegation_subagent_status"])
      expect(direct.described.get(name)!.description).not.toContain("Inside execute, call");
    // The retired host surface is absent in the direct fallback too.
    const hostArgument = JSON.stringify(direct.described.get("subagent")!.parameters);
    expect(JSON.parse(hostArgument).properties).not.toHaveProperty("host");
    expect(direct.direct).not.toContain("delegation_hosts");
    const listed = (await service.client.session.context({ sessionID: fallback.id })).flatMap(
      (message) =>
        message.type === "assistant"
          ? message.content.filter(
              (part) => part.type === "tool" && part.name === "delegation_subagent_list",
            )
          : [],
    );
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ state: { status: "completed" } });

    // A deny rule for one tool hides it from the catalog and refuses it inside a script.
    const waitless = await session("nowait");
    const hidden = await ask(service, waitless.id, [{ text: "Nothing to run" }]);
    expect(hidden.instructions).not.toContain("tools.delegation.subagent_wait(");
    expect(hidden.instructions).toContain("tools.delegation.subagent_status(");
    const attempt = await callTool(service.client, waitless.id, "execute", {
      code: 'return await tools.delegation.subagent_wait({ group: "cm" });',
    });
    expect(attempt.status === "completed" && attempt.metadata?.error).toBe(true);

    const webless = await session("noweb");
    const noweb = await ask(service, webless.id, [{ text: "Nothing to run" }]);
    expect(noweb.direct).not.toContain("websearch");
    expect(noweb.direct).toContain("execute");
  } finally {
    await shared.release(service);
  }
}, 90_000);

function results(state: Awaited<ReturnType<typeof callTool>>): string[] {
  if (state.status !== "completed" || state.content[0]?.type !== "text")
    throw new Error("Expected a completed execute call with text");
  return JSON.parse(state.content[0].text);
}

test("cancel and archive give the same outcome when a script repeats them or runs again", async () => {
  // Both tools are safe across retries independently of the per-call ID.
  const service = await shared();
  try {
    const parent = await rootSession(service);
    const workerTurns = () => modelRequests(service, "worker");
    service.worker[workerTurns()] = {
      text: Array.from({ length: 200 }, () => "Still working."),
      delayMs: 50,
    };
    await callTool(service.client, parent.id, "subagent", {
      agent: "worker",
      description: "Runner",
      prompt: "Work for a long time",
    });
    const runner = await childTitled(service, parent.id, "Runner");
    await eventually(async () =>
      expect(Object.keys(await service.client.session.active())).toContain(runner.id),
    );

    const cancel = `const target = { sessionID: ${JSON.stringify(runner.id)} };
      const first = await tools.delegation.subagent_cancel(target);
      const second = await tools.delegation.subagent_cancel(target);
      const [third, fourth] = await Promise.all([
        tools.delegation.subagent_cancel(target),
        tools.delegation.subagent_cancel(target),
      ]);
      return JSON.stringify([first, second, third, fourth]);`;
    const interrupted = results(
      await callTool(service.client, parent.id, "execute", { code: cancel }),
    );
    expect(interrupted).toHaveLength(4);
    for (const result of interrupted)
      expect(JSON.parse(result)).toEqual({ status: "interrupted", sessionIDs: [runner.id] });
    expect(Object.keys(await service.client.session.active())).not.toContain(runner.id);
    const turnsAfterCancel = workerTurns();
    // The same program as a new call: nothing is resumed, and the child stays stopped.
    const again = results(await callTool(service.client, parent.id, "execute", { code: cancel }));
    expect(again).toEqual(interrupted);
    expect(Object.keys(await service.client.session.active())).not.toContain(runner.id);
    expect(workerTurns()).toBe(turnsAfterCancel);

    await callTool(service.client, parent.id, "subagent", {
      agent: "worker",
      description: "Finished",
      prompt: "Finish",
    });
    const finished = await childTitled(service, parent.id, "Finished");
    await service.client.experimental.session.wait({ sessionID: finished.id });
    const archive = `const target = { sessionID: ${JSON.stringify(finished.id)} };
      const inspected = JSON.parse(await tools.delegation.subagent_archive(target));
      const confirm = { ...target, expectedTreeRevision: inspected.expectedTreeRevision };
      const outcomes = [];
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          outcomes.push(await tools.delegation.subagent_archive(confirm));
        } catch (error) {
          outcomes.push("refused: " + String(error));
        }
      }
      return JSON.stringify(outcomes);`;
    const [archived, repeated] = results(
      await callTool(service.client, parent.id, "execute", { code: archive }),
    );
    expect(JSON.parse(archived)).toEqual({ status: "archived", sessionIDs: [finished.id] });
    // The revision it confirmed no longer describes the tree, so the repeat is refused.
    expect(repeated).toContain("descendant tree changed");
    const stamp = (await service.client.session.get({ sessionID: finished.id })).time.archived;
    expect(stamp).toBeDefined();
    // Running the program again re-inspects and archives nothing a second time.
    const rerun = results(await callTool(service.client, parent.id, "execute", { code: archive }));
    expect(JSON.parse(rerun[0])).toMatchObject({ status: "archived" });
    expect((await service.client.session.get({ sessionID: finished.id })).time.archived).toBe(
      stamp,
    );
  } finally {
    await shared.release(service);
  }
}, 90_000);

test("subagent_send stays a direct tool and a script cannot reach it", async () => {
  const service = await shared();
  try {
    const parent = await rootSession(service);
    await callTool(service.client, parent.id, "subagent", {
      agent: "worker",
      description: "Receiver",
      prompt: "Wait for messages",
    });
    const child = await childTitled(service, parent.id, "Receiver");
    await service.client.experimental.session.wait({ sessionID: child.id });
    const received = async () =>
      (await service.client.session.context({ sessionID: child.id })).flatMap((message) =>
        message.type === "user" ? [message.text] : [],
      );
    const before = (await received()).length;

    // Not in the catalog, so a script cannot reach it and nothing is delivered.
    const nested = await callTool(service.client, parent.id, "execute", {
      code: `return await tools.delegation.subagent_send({ sessionID: ${JSON.stringify(child.id)}, prompt: "from a script", delivery: "queue" });`,
    });
    expect(nested.status === "completed" && nested.metadata?.error).toBe(true);
    await service.client.experimental.session.wait({ sessionID: child.id });
    expect(await received()).toHaveLength(before);

    // As separate direct calls each send has its own call identity, so both are delivered.
    for (const prompt of ["first direct", "second direct"]) {
      const sent = await callTool(service.client, parent.id, "subagent_send", {
        sessionID: child.id,
        prompt,
        delivery: "queue",
      });
      expect(toolValue(sent)).toMatchObject({ status: "admitted", delivery: "queue" });
      await service.client.experimental.session.wait({ sessionID: child.id });
    }
    const delivered = await received();
    expect(delivered).toContain("first direct");
    expect(delivered).toContain("second direct");
  } finally {
    await shared.release(service);
  }
}, 90_000);

test("subagent (launch) stays a direct tool: a script cannot launch, and direct launches are tracked", async () => {
  // OpenCode exposes launch directly. The plugin adds placement and tracking without moving it.
  const service = await shared();
  try {
    const parent = await rootSession(service);
    const sent = await ask(service, parent.id, [{ text: "Nothing to run" }]);
    expect(sent.direct).toContain("subagent");
    expect(sent.instructions).not.toContain("tools.delegation.subagent(");
    const children = async () => (await service.client.session.list({ parentID: parent.id })).data;
    // A shared service's plugin storage holds every case's edges; read this case's tree.
    const edges = async () =>
      (await edgeListing(service, [parent.id, ...(await children()).map((child) => child.id)]))
        .edges;

    const nested = await callTool(service.client, parent.id, "execute", {
      code: `return await tools.delegation.subagent({ agent: "worker", description: "From a script", prompt: "Never runs" });`,
    });
    expect(nested.status === "completed" && nested.metadata?.error).toBe(true);
    expect(await children()).toHaveLength(0);
    expect(await edges()).toHaveLength(0);

    // Separate direct calls each have their own identity: every child has exactly one edge.
    for (const title of ["First", "Second"]) {
      const launch = await callTool(service.client, parent.id, "subagent", {
        agent: "worker",
        description: title,
        prompt: `Task ${title}`,
      });
      expect(launch.status).toBe("completed");
      expect(JSON.stringify(launch)).toContain("working in the background");
    }
    const launched = await children();
    expect(launched.map((child) => child.title ?? "").toSorted()).toEqual(["First", "Second"]);
    expect(
      (await edges()).map((edge) => string(record(edge).sessionID, "sessionID")).toSorted(),
    ).toEqual(launched.map((child) => child.id).toSorted());
    // What Hoorse's working pill and completion rows read: the native tree and the parent's
    // completion notices, neither of which comes from the launch tool part.
    for (const child of launched) {
      expect(child.parentID).toBe(parent.id);
      await service.client.experimental.session.wait({ sessionID: child.id });
    }
    await eventually(async () => {
      const notices = (
        await service.client.message.list({ sessionID: parent.id, type: "synthetic" })
      ).data;
      const reported = notices.flatMap((message) =>
        message.metadata?.source === "subagent"
          ? [string(message.metadata.childID, "childID")]
          : [],
      );
      expect(reported.toSorted()).toEqual(launched.map((child) => child.id).toSorted());
    });
  } finally {
    await shared.release(service);
  }
}, 90_000);
