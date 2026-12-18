import { expect, test } from "bun:test";
import { join } from "node:path";
import { startService } from "./fixture-service.js";
import { callTool } from "./fixture-tools.js";
import { record } from "./fixture-rpc.js";
import { eventually, reported } from "../../test-utils/fixtures";
import {
  childrenOf,
  completionNotices,
  edgeListing,
  rootSession,
  seedPluginRows,
  settled,
} from "./subagent-fixture.js";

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

test("edges stored with or without the retired flag load on every read, quietly", async () => {
  const service = await startService({ problems: true });
  try {
    const parent = await rootSession(service);
    await service.stopForRestart();
    const edge = (operationID: string, sessionID: string, extra: object = {}) => ({
      version: 1,
      kind: "native",
      parentSessionID: parent.id,
      messageID: "msg_1",
      callID: "call_1",
      sessionID,
      operationID,
      inputDigest: "digest",
      inputID: "input",
      logicalDepth: 1,
      group: null,
      createdAt: 1,
      ...extra,
    });
    seedPluginRows(service, {
      "delegation/edge/flagged": edge("flagged", "ses_flagged_child", {
        permanent: true,
        createdAt: 1,
      }),
      "delegation/edge/plain": edge("plain", "ses_plain_child", { createdAt: 2 }),
      "delegation/edge/off": edge("off", "ses_off_child", {
        permanent: false,
        createdAt: 3,
      }),
      "delegation/policy/ses_flagged_child": { permanent: true },
    });
    await service.restart();
    for (let read = 0; read < 3; read++) {
      const listing = await edgeListing(service);
      expect(listing.edges.map((item) => item.sessionID).toSorted()).toEqual([
        "ses_flagged_child",
        "ses_off_child",
        "ses_plain_child",
      ]);
      expect(listing.currentOperationIDs.toSorted()).toEqual(["flagged", "off", "plain"]);
      for (const item of listing.edges) expect(item).not.toHaveProperty("permanent");
    }
    const { problems } = await reported(service.client, service.directory);
    // The harness intentionally fails native Claude launches; the catalog can report that here.
    expect(
      problems.filter(
        ({ code, message }) =>
          code !== "claude.catalog" || !message.includes("reason=native_probe_failed"),
      ),
    ).toEqual([]);
  } finally {
    await service.close();
  }
}, 60_000);
