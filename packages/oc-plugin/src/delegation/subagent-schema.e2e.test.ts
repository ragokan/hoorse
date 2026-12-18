import { expect, test } from "bun:test";
import { join } from "node:path";
import { startService } from "./fixture-service.js";
import { callTool } from "./fixture-tools.js";
import { record } from "./fixture-rpc.js";
import { eventually } from "../../test-utils/fixtures";
import { childrenOf, completionNotices, edgeListing, settled } from "./subagent-fixture.js";

test("the closed launch schema strips retired arguments and leaves them out of edges", async () => {
  const service = await startService({ recordSubagentInput: true });
  try {
    const parent = await service.client.session.create({
      location: { directory: service.directory },
    });
    const task = { agent: "worker", description: "Retired arguments", prompt: "Finish" };
    // Removed flags and misspellings never reach the plugin.
    const launch = await callTool(service.client, parent.id, "subagent", {
      ...task,
      permanent: true,
      keepAlive: true,
      host: "removed",
      background: false,
      notifyOnFinish: false,
      permanant: true,
      backgound: true,
      notify: true,
    });
    expect(launch).toMatchObject({ status: "completed", metadata: { status: "running" } });
    expect(await Bun.file(join(service.root, "subagent-input.json")).json()).toEqual(task);
    const children = await childrenOf(service, parent.id);
    expect(children).toHaveLength(1);
    const child = children[0]!;
    await settled(service, child.id);
    expect((await service.client.session.get({ sessionID: child.id })).outcome).toBe("succeeded");
    await eventually(async () =>
      expect(await completionNotices(service, parent.id, child.id)).toHaveLength(1),
    );
    const listing = await edgeListing(service, [parent.id]);
    expect(listing.edges).toHaveLength(1);
    expect(listing.current).toMatchObject([
      {
        sessionID: child.id,
        kind: "native",
        group: null,
      },
    ]);
    expect(listing.edges[0]).not.toHaveProperty("permanent");
    expect(listing.current[0]).not.toHaveProperty("permanent");

    const request = record(
      service.model.requests.find((entry) => entry.model === "scripted")!.body,
    );
    const tools = request.tools as {
      function: { name: string; description: string; parameters: unknown };
    }[];
    const subagent = tools.find((tool) => tool.function.name === "subagent")!.function;
    const parameters = record(subagent.parameters);
    const properties = record(parameters.properties);
    expect(Object.keys(properties).sort()).toEqual([
      "agent",
      "description",
      "group",
      "model",
      "prompt",
      "sessionID",
    ]);
    expect(JSON.stringify(subagent)).not.toContain("permanent");
    expect(parameters.additionalProperties).toBe(false);
    expect(subagent.description).toContain("when a group's results are needed now");
    expect(subagent.description).toContain("or for a pending question");
    expect(subagent.description).toContain("otherwise rely on the native report");
    expect(subagent.description).toContain("Do not sleep, poll, or proactively check");
    // `subagent_send` states its default delivery and the alternative where models read them.
    const send = tools.find((tool) => tool.function.name === "subagent_send")!.function;
    expect(send.description).toContain("Delivery defaults to steer");
    expect(send.description).toContain('delivery: "queue"');
    const delivery = record(record(record(send.parameters).properties).delivery);
    expect(delivery.enum).toEqual(["steer", "queue"]);
    expect(delivery.description).toContain("Defaults to steer when omitted");
    expect(delivery.description).toContain("queue holds the prompt");
  } finally {
    await service.close();
  }
}, 30_000);
