import { expect, test } from "bun:test";
import { sharedServices } from "./shared-service.js";
import { callTool } from "./fixture-tools.js";
import { string } from "./values.js";
import { record, toolValue } from "./fixture-rpc.js";
import { eventually } from "../../test-utils/fixtures";
import {
  activeIDs,
  callToolAs,
  childrenOf,
  childTitled,
  completionNotices,
  edgeListing,
  modelRequests,
  rootSession,
  scriptNext,
  settled,
  toolStates,
} from "./subagent-fixture.js";

const shared = sharedServices();

/**
 * The plugin keeps every case's edges in one store when cases share a service, so a case reads the
 * edges of its own tree: its root, and the children that could have launched something.
 */
async function treeEdges(service: Parameters<typeof childrenOf>[0], rootID: string) {
  const children = await childrenOf(service, rootID);
  return edgeListing(service, [rootID, ...children.map((child) => child.id)]);
}

// Production sets `experimental.subagent_depth` to 1, so these run at 1 unless a case needs a
// deeper tree.

test("every supported launch returns immediately and records policy and a notice", async () => {
  const service = await shared({ subagentDepth: 1 });
  try {
    const parent = await rootSession(service);
    const launch = (input: Record<string, unknown>) =>
      callTool(service.client, parent.id, "subagent", {
        agent: "worker",
        prompt: "Do the task",
        ...input,
      });

    const variants = [{ description: "Ordinary" }, { description: "Second" }];
    for (const variant of variants) {
      const gate = Promise.withResolvers<void>();
      scriptNext(service, "worker", {
        text: `${variant.description} answer`,
        responseGate: gate.promise,
      });
      try {
        const launched = await launch(variant);
        expect(launched.status).toBe("completed");
        if (launched.status !== "completed") throw new Error("Launch failed");
        const result = launched.metadata;
        if (result === undefined) throw new Error("Missing native launch metadata");
        expect(result).toMatchObject({ status: "running" });
        expect(result.sessionID).toBeString();
        expect(
          await completionNotices(service, parent.id, string(result.sessionID, "sessionID")),
        ).toEqual([]);
      } finally {
        gate.resolve();
      }
      const child = await childTitled(service, parent.id, variant.description);
      await settled(service, child.id);
      await eventually(async () => {
        const found = await completionNotices(service, parent.id, child.id);
        expect(found).toHaveLength(1);
        expect(found[0]).toMatchObject({ state: "completed" });
        expect(found[0].text).toContain(`${variant.description} answer`);
      });
      await settled(service, parent.id);
    }
    for (const index of [1, 2])
      expect(
        (
          await launch({
            description: `Squad ${index}`,
            group: "squad",
          })
        ).status,
      ).toBe("completed");
    const squad = [
      await childTitled(service, parent.id, "Squad 1"),
      await childTitled(service, parent.id, "Squad 2"),
    ];
    const waited = toolValue(
      await callTool(service.client, parent.id, "subagent_wait", { group: "squad" }),
    );
    expect(waited).toMatchObject({ group: "squad", status: "completed" });
    expect(waited.sessions).toHaveLength(2);

    for (const child of squad)
      await eventually(async () =>
        expect(await completionNotices(service, parent.id, child.id)).toHaveLength(1),
      );

    const second = await childTitled(service, parent.id, "Second");
    const ordinary = await childTitled(service, parent.id, "Ordinary");
    const { edges, current } = await edgeListing(service, [parent.id]);
    expect(edges).toHaveLength(4);
    // One committed policy per child: no historical edge outranks the current one.
    expect(current).toHaveLength(4);
    const edgeOf = (id: string) => edges.find((edge) => edge.sessionID === id);
    // Edges carry local ancestry and policy without placement fields.
    for (const edge of edges)
      expect(edge).toMatchObject({
        parentSessionID: parent.id,
        logicalDepth: 1,
        kind: "native",
      });
    expect(edgeOf(ordinary.id)).toMatchObject({ group: null });
    expect(edgeOf(second.id)).toMatchObject({ group: null });
    expect(edgeOf(ordinary.id)).not.toHaveProperty("permanent");
    for (const child of squad) expect(edgeOf(child.id)).toMatchObject({ group: "squad" });

    const listed = toolValue(await callTool(service.client, parent.id, "subagent_list", {}));
    if (!Array.isArray(listed.local)) throw new Error("Expected local sessions");
    expect(listed.local.map((session) => string(record(session).id, "id")).toSorted()).toEqual(
      [ordinary, second, ...squad].map((child) => child.id).toSorted(),
    );
  } finally {
    await shared.release(service);
  }
}, 120_000);

test("parallel launches in one turn each get their own child, edge and notice", async () => {
  const service = await shared({ subagentDepth: 1 });
  try {
    const parent = await rootSession(service);
    const launches = [
      { description: "Parallel A" },
      { description: "Parallel B" },
      { description: "Parallel grouped", group: "batch" },
      { description: "Parallel ordinary" },
    ];
    const turn = modelRequests(service, "scripted");
    service.turns[turn] = {
      toolCalls: launches.map((launch) => ({
        name: "subagent",
        args: { agent: "worker", prompt: "Work in parallel", ...launch },
      })),
    };
    service.turns[turn + 1] = { text: "Parent launched the batch" };
    await service.client.session.prompt({ sessionID: parent.id, text: "Launch the batch." });
    await service.client.experimental.session.wait({ sessionID: parent.id });

    const children = await childrenOf(service, parent.id);
    expect(
      children.map((child) => child.title).toSorted((a, b) => (a ?? "").localeCompare(b ?? "")),
    ).toEqual(launches.map((launch) => launch.description).toSorted((a, b) => a.localeCompare(b)));
    const history = await toolStates(service, parent.id, "subagent");
    expect(history).toHaveLength(launches.length);
    for (const state of history) expect(state).toMatchObject({ status: "completed" });

    // Every child has exactly one current edge, with its own policy and a distinct operation.
    const { edges, current } = await edgeListing(service, [parent.id]);
    expect(edges).toHaveLength(launches.length);
    expect(current).toHaveLength(launches.length);
    expect(new Set(edges.map((edge) => edge.operationID)).size).toBe(launches.length);
    const edgeFor = (description: string) =>
      edges.find((edge) => edge.sessionID === children.find((c) => c.title === description)!.id);
    expect(edgeFor("Parallel A")).toMatchObject({ kind: "native" });
    expect(edgeFor("Parallel B")).toMatchObject({ kind: "native" });
    expect(edgeFor("Parallel A")).not.toHaveProperty("permanent");
    expect(edgeFor("Parallel B")).not.toHaveProperty("permanent");
    expect(edgeFor("Parallel grouped")).toMatchObject({
      kind: "native",
      group: "batch",
    });
    for (const child of children) await settled(service, child.id);

    for (const child of children)
      await eventually(async () =>
        expect(await completionNotices(service, parent.id, child.id)).toHaveLength(1),
      );
    await settled(service, parent.id);
    await Bun.sleep(500);
    for (const child of children)
      expect(await completionNotices(service, parent.id, child.id)).toHaveLength(1);
    expect(await activeIDs(service)).toEqual([]);
  } finally {
    await shared.release(service);
  }
}, 90_000);

test.each([1])(
  "the depth limit (%p) hides subagent from a child and keeps the tree flat",
  async (depth) => {
    const service = await shared({ subagentDepth: depth });
    try {
      const parent = await rootSession(service);
      {
        // The root launches a child; that child's own turn tries to launch another.
        scriptNext(service, "worker", {
          toolCalls: [
            {
              name: "subagent",
              args: {
                agent: "worker",
                description: "Too deep",
                prompt: "Nest",
              },
            },
          ],
        });
        expect(
          (
            await callTool(service.client, parent.id, "subagent", {
              agent: "worker",
              description: "Depth one",
              prompt: "Try to nest",
            })
          ).status,
        ).toBe("completed");
        const child = await childTitled(service, parent.id, "Depth one");
        await settled(service, child.id);
        // Since OpenCode 2.6.0 a session at the limit is not offered the tool at all.
        const attempts = await toolStates(service, child.id, "subagent");
        expect(attempts).toHaveLength(1);
        expect(attempts[0]).toMatchObject({ status: "error" });
        expect(JSON.stringify(attempts[0])).toContain('No tool named \\"subagent\\"');
        expect(await childrenOf(service, child.id)).toEqual([]);
      }
      const { edges } = await treeEdges(service, parent.id);
      // Only the depth-one launches exist; none of the refused ones left a record.
      expect(edges).toHaveLength(1);
      expect(edges.every((edge) => edge.parentSessionID === parent.id)).toBe(true);
      expect(edges.every((edge) => edge.logicalDepth === 1)).toBe(true);
      // Continuing an existing child is not a deeper launch: the root is still at depth zero.
      const first = await childTitled(service, parent.id, "Depth one");
      scriptNext(service, "worker", { text: "Continued at depth zero" });
      expect(
        (
          await callTool(service.client, parent.id, "subagent", {
            agent: "worker",
            sessionID: first.id,
            description: "Depth one",
            prompt: "Continue",
          })
        ).status,
      ).toBe("completed");
      await settled(service, first.id);
      expect(JSON.stringify(await toolStates(service, first.id, "subagent"))).not.toContain(
        "Continued",
      );
      expect(
        JSON.stringify(await service.client.session.context({ sessionID: first.id })),
      ).toContain("Continued at depth zero");
    } finally {
      await shared.release(service);
    }
  },
  120_000,
);

// No configured limit is OpenCode 2.6.0's default of 2.
test.each([2, null])(
  "a limit of %p allows one grandchild and refuses the next level",
  async (depth) => {
    const service = await shared({ subagentDepth: depth });
    try {
      const parent = await rootSession(service);
      const base = modelRequests(service, "worker");
      const launch = (description: string) => ({
        name: "subagent",
        args: { agent: "worker", description, prompt: "Go deeper" },
      });
      // child -> grandchild -> great-grandchild attempt, then each returns its answer.
      service.worker[base] = { toolCalls: [launch("Grandchild")] };
      service.worker[base + 1] = { toolCalls: [launch("Great-grandchild")] };
      service.worker[base + 2] = { text: "Grandchild done" };
      service.worker[base + 3] = { text: "Child done" };
      expect(
        (
          await callTool(service.client, parent.id, "subagent", {
            agent: "worker",
            description: "Child",
            prompt: "Start",
          })
        ).status,
      ).toBe("completed");
      const child = await childTitled(service, parent.id, "Child");
      await settled(service, child.id);
      await eventually(async () => expect(await childrenOf(service, child.id)).toHaveLength(1));
      const grandchild = await childTitled(service, child.id, "Grandchild");
      await settled(service, grandchild.id);
      expect(await childrenOf(service, grandchild.id)).toEqual([]);
      const refused = await toolStates(service, grandchild.id, "subagent");
      expect(refused).toHaveLength(1);
      expect(JSON.stringify(refused[0])).toContain('No tool named \\"subagent\\"');
      const { edges } = await edgeListing(service, [parent.id, child.id, grandchild.id]);
      expect(
        edges
          .map((edge) => [string(edge.sessionID, "sessionID"), edge.logicalDepth] as const)
          .toSorted(([a], [b]) => a.localeCompare(b)),
      ).toEqual(
        (
          [
            [child.id, 1],
            [grandchild.id, 2],
          ] as const
        ).toSorted(([a], [b]) => a.localeCompare(b)),
      );
    } finally {
      await shared.release(service);
    }
  },
  60_000,
);

test("a rejected local model leaves no orphan edge, session or reservation", async () => {
  const service = await shared({ subagentDepth: 1 });
  try {
    const parent = await rootSession(service);
    {
      const rejected = await callTool(service.client, parent.id, "subagent", {
        agent: "worker",
        description: "Invalid reference",
        prompt: "Never runs",
        model: "invalid-model-reference",
      });
      expect(rejected.status).toBe("error");
      expect(JSON.stringify(rejected)).toContain("Invalid model");
    }
    expect(await childrenOf(service, parent.id)).toEqual([]);
    expect((await treeEdges(service, parent.id)).edges).toEqual([]);
    expect(modelRequests(service, "worker")).toBe(0);
    // The rejected launch must not poison a group the caller then waits on.
    const rejected = await callTool(service.client, parent.id, "subagent", {
      agent: "worker",
      description: "Invalid grouped",
      prompt: "Never runs",
      model: "invalid-model-reference",
      group: "mixed",
    });
    expect(rejected.status).toBe("error");
    await callTool(service.client, parent.id, "subagent", {
      agent: "worker",
      description: "Valid grouped",
      prompt: "Runs",
      group: "mixed",
    });
    const waited = toolValue(
      await callTool(service.client, parent.id, "subagent_wait", { group: "mixed" }),
    );
    expect(waited).toMatchObject({ group: "mixed", status: "completed" });
    expect(waited.sessions).toHaveLength(1);
    expect((await treeEdges(service, parent.id)).edges).toHaveLength(1);
  } finally {
    await shared.release(service);
  }
}, 60_000);

test("a child's model comes from the caller, then its Agent, then the parent", async () => {
  const service = await shared({
    subagentDepth: 1,
    agents: { inherit: { mode: "all" } },
  });
  try {
    const defaultParent = await service.client.session.create({
      location: { directory: service.directory },
      model: { providerID: "hoorse-test", id: "scripted" },
    });
    const relayParent = await service.client.session.create({
      location: { directory: service.directory },
      model: { providerID: "hoorse-test", id: "relay" },
    });
    const modelOf = async (sessionID: string) =>
      (await service.client.session.get({ sessionID })).model?.id;

    // Agent default: configured model wins over the parent's.
    await callTool(service.client, defaultParent.id, "subagent", {
      agent: "worker",
      description: "Configured",
      prompt: "Go",
    });
    const configured = await childTitled(service, defaultParent.id, "Configured");
    await settled(service, configured.id);
    expect(await modelOf(configured.id)).toBe("worker");

    // Caller wins over the Agent's configured model.
    await callTool(service.client, defaultParent.id, "subagent", {
      agent: "worker",
      description: "Explicit",
      prompt: "Go",
      model: "hoorse-test/relay",
    });
    const explicit = await childTitled(service, defaultParent.id, "Explicit");
    await settled(service, explicit.id);
    expect(await modelOf(explicit.id)).toBe("relay");
    expect(modelRequests(service, "relay")).toBe(1);

    // An Agent without a model inherits the parent's current model, whichever it is.
    await callTool(service.client, defaultParent.id, "subagent", {
      agent: "inherit",
      description: "Inherits default",
      prompt: "Go",
    });
    const inheritedDefault = await childTitled(service, defaultParent.id, "Inherits default");
    await settled(service, inheritedDefault.id);
    expect(await modelOf(inheritedDefault.id)).toBe("scripted");
    await settled(service, defaultParent.id);

    const viaRelay = await callToolAs(service, relayParent.id, "relay", "subagent", {
      agent: "inherit",
      description: "Inherits relay",
      prompt: "Go",
    });
    expect(viaRelay.status).toBe("completed");
    const inheritedRelay = await childTitled(service, relayParent.id, "Inherits relay");
    await settled(service, inheritedRelay.id);
    expect(await modelOf(inheritedRelay.id)).toBe("relay");

    // The same Agent keeps the child's current model on a continuation unless one is passed.
    await callTool(service.client, defaultParent.id, "subagent", {
      agent: "worker",
      sessionID: explicit.id,
      description: "Explicit",
      prompt: "Again",
    });
    await settled(service, explicit.id);
    expect(await modelOf(explicit.id)).toBe("relay");
    await callTool(service.client, defaultParent.id, "subagent", {
      agent: "worker",
      sessionID: explicit.id,
      description: "Explicit",
      prompt: "Switch back",
      model: "hoorse-test/worker",
    });
    await settled(service, explicit.id);
    expect(await modelOf(explicit.id)).toBe("worker");
  } finally {
    await shared.release(service);
  }
}, 90_000);

test.each(["general", "explore"] as const)(
  "native %s inherits the parent model when unconfigured and honors overrides",
  async (agent) => {
    const service = await shared({
      subagentDepth: 1,
      nativeAgents: true,
      agents: { general: { model: "hoorse-test/relay" } },
    });
    try {
      const parent = await service.client.session.create({
        location: { directory: service.directory },
        model: { providerID: "hoorse-test", id: "scripted" },
      });
      const configured = agent === "general" ? "relay" : "scripted";
      {
        const result = await callTool(service.client, parent.id, "subagent", {
          agent,
          description: `${agent} default`,
          prompt: "Answer briefly",
        });
        expect(result.status).toBe("completed");
        const child = await childTitled(service, parent.id, `${agent} default`);
        await settled(service, child.id);
        await settled(service, parent.id);
        const current = await service.client.session.get({ sessionID: child.id });
        expect(current.agent).toBe(agent);
        expect(current.outcome).toBe("succeeded");
        // Unconfigured Explore inherits the parent; configured General uses its own model.
        expect(current.model?.id).toBe(configured);
      }
      // A caller-supplied model beats the Agent's configured one.
      await callTool(service.client, parent.id, "subagent", {
        agent,
        description: `${agent} explicit`,
        prompt: "Answer briefly",
        model: "hoorse-test/worker",
      });
      const explicit = await childTitled(service, parent.id, `${agent} explicit`);
      await settled(service, explicit.id);
      expect((await service.client.session.get({ sessionID: explicit.id })).model?.id).toBe(
        "worker",
      );
      const { edges } = await edgeListing(service, [parent.id]);
      expect(edges).toHaveLength(2);
    } finally {
      await shared.release(service);
    }
  },
  120_000,
);

test("a disabled Agent refuses a launch and leaves no child or edge", async () => {
  // The fixture disables native General and Explore through native config.
  const service = await shared({ subagentDepth: 1 });
  try {
    const parent = await rootSession(service);
    for (const agent of ["general", "explore", "no-such-agent"]) {
      const refused = await callTool(service.client, parent.id, "subagent", {
        agent,
        description: `Refused ${agent}`,
        prompt: "Never runs",
      });
      expect(refused.status).toBe("error");
    }
    expect(await childrenOf(service, parent.id)).toEqual([]);
    expect((await treeEdges(service, parent.id)).edges).toEqual([]);
    // A primary Agent never runs as a subagent either.
    const primary = await callTool(service.client, parent.id, "subagent", {
      agent: "build",
      description: "Primary",
      prompt: "Never runs",
    });
    expect(primary.status).toBe("error");
    expect(JSON.stringify(primary)).toContain("cannot run as a subagent");
    expect(await childrenOf(service, parent.id)).toEqual([]);
  } finally {
    await shared.release(service);
  }
}, 90_000);
