import { expect, test } from "bun:test";
import { startService } from "./fixture-service.js";
import { callTool } from "./fixture-tools.js";
import { record, toolValue } from "./fixture-rpc.js";
import { eventually } from "../../test-utils/fixtures";
import { rootSession, toolTurn } from "./subagent-fixture.js";

type Service = Awaited<ReturnType<typeof startService>>;

const regions = [
  { label: "North", description: "Northern region" },
  { label: "South", description: "Southern region" },
];

/** A turn that asks the native question tool to choose a region from `options`. */
const askRegion = (options = regions) =>
  toolTurn("question", { questions: [{ header: "Region", question: "Choose a region", options }] });

/** The session's one pending question and an answer choosing its first or last option. */
async function pendingAnswer(
  service: Service,
  sessionID: string,
  pick: "first" | "last",
  timeout?: number,
) {
  let pending: { formID: string; fieldKey: string; answer: string | string[] } | undefined;
  await eventually(async () => {
    const forms = await service.client.session.form.list({ sessionID });
    expect(forms).toHaveLength(1);
    const field = forms[0]!.fields[0]!;
    const options = field.type === "string" || field.type === "multiselect" ? field.options : [];
    const value =
      (pick === "first" ? options?.[0] : options?.at(-1))?.value ||
      (pick === "first" ? "North" : "Region 30");
    const answer = field.type === "multiselect" ? [value] : value;
    pending = { formID: forms[0]!.id, fieldKey: field.key, answer };
  }, timeout);
  return pending!;
}

test(`Local nested questions route through the delegated root`, async () => {
  const source = await startService({ subagentDepth: 2 });
  const gate = Promise.withResolvers<void>();
  let rootID = "";
  let leafID = "";
  try {
    source.relay[0] = {
      responseGate: gate.promise,
      ...askRegion([
        ...regions,
        ...Array.from({ length: 28 }, (_, index) => ({
          label: `Region ${index + 3}`,
          description: `Additional region ${index + 3}`,
        })),
      ]),
    };
    source.relay[1] = { text: "Nested child resumed" };
    source.worker[0] = toolTurn("subagent", {
      agent: "relay",
      description: "Nested question child",
      prompt: "Ask a question",
      permanent: true,
    });
    source.worker[1] = { text: "Delegated the nested child" };
    const parent = await rootSession(source);
    expect(
      (
        await callTool(source.client, parent.id, "subagent", {
          agent: "worker",
          description: "Delegated root",
          prompt: "Delegate the nested child",
          permanent: true,
        })
      ).status,
    ).toBe("completed");
    await eventually(async () => {
      const root = (await source.client.session.list()).data.find(
        (item) => item.agent === "worker",
      );
      const leaf = (await source.client.session.list()).data.find((item) => item.agent === "relay");
      expect(root).toBeDefined();
      expect(leaf).toBeDefined();
      rootID = root!.id;
      leafID = leaf!.id;
    });
    await source.client.experimental.session.wait({ sessionID: rootID });
    expect((await source.client.session.get({ sessionID: rootID })).outcome).toBe("succeeded");
    gate.resolve();
    const { formID, fieldKey, answer } = await pendingAnswer(source, leafID, "last", 5000);
    await eventually(async () => {
      const notices = await source.client.message.list({
        sessionID: parent.id,
        type: "synthetic",
      });
      expect(JSON.stringify(notices)).toContain(formID);
      expect(JSON.stringify(notices)).toContain("truncated");
    }, 10000);
    const route = { sessionID: rootID };
    const inspected = toolValue(
      await callTool(source.client, parent.id, "subagent_status", { ...route, formID }),
    );
    const complete = record(inspected.form);
    expect(complete.id).toBe(formID);
    expect(JSON.stringify(complete)).toContain("Region 30");
    expect(Array.isArray(complete.fields)).toBe(true);
    const fullField = record((complete.fields as unknown[])[0]);
    expect(fullField.options).toHaveLength(30);
    const outsider = await rootSession(source);
    expect(
      (await callTool(source.client, outsider.id, "subagent_status", { ...route, formID })).status,
    ).toBe("error");
    const human = await source.client.session.form.create({
      sessionID: leafID,
      title: "Human only",
      metadata: { kind: "question", humanOnly: true },
      fields: [{ key: "choice", type: "string" }],
    });
    const humanRead = toolValue(
      await callTool(source.client, parent.id, "subagent_status", { ...route, formID: human.id }),
    );
    expect(record(humanRead.form).id).toBe(human.id);
    const refused = await callTool(source.client, parent.id, "subagent_send", {
      ...route,
      formID: human.id,
      answer: { choice: "approve" },
    });
    expect(refused.status).toBe("error");
    expect(
      (await source.client.session.form.get({ sessionID: leafID, formID: human.id })).state.status,
    ).toBe("pending");
    const sent = await callTool(source.client, parent.id, "subagent_send", {
      ...route,
      formID,
      answer: { [fieldKey]: answer },
    });
    expect(sent.status).toBe("completed");
    await source.client.experimental.session.wait({ sessionID: leafID });
    expect((await source.client.session.form.get({ sessionID: leafID, formID })).state.status).toBe(
      "answered",
    );
    expect(JSON.stringify(await source.client.session.context({ sessionID: leafID }))).toContain(
      "Nested child resumed",
    );
  } finally {
    gate.resolve();
    if (leafID)
      await source.client.session
        .interrupt({ sessionID: leafID, resume: false })
        .catch(() => undefined);
    if (rootID)
      await source.client.session
        .interrupt({ sessionID: rootID, resume: false })
        .catch(() => undefined);
    await source.close();
  }
}, 60000);
