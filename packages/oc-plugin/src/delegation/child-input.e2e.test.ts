import { expect, test } from "bun:test";
import { sharedServices } from "./shared-service.js";
import { callTool } from "./fixture-tools.js";
import { modelRequests, rootSession } from "./subagent-fixture.js";
import { record, toolValue } from "./fixture-rpc.js";
import { eventually } from "../../test-utils/fixtures";

const shared = sharedServices();

const question = "Which deployment region should we use?";
const options = [
  { label: "North", description: "Northern region" },
  { label: "South", description: "Southern region" },
];
const askRegion = {
  name: "question",
  args: { questions: [{ header: "Region", question, options }] },
};

test("native notice overflow is explicit in status, preserves human forms and clears after native replies", async () => {
  const service = await shared();
  const gate = Promise.withResolvers<void>();
  const parentReply = Promise.withResolvers<void>();
  let childID = "";
  try {
    service.worker[0] = { responseGate: gate.promise, text: "Human decisions remain native" };
    const parent = await rootSession(service);
    await callTool(service.client, parent.id, "subagent", {
      agent: "worker",
      description: "Many human decisions",
      prompt: "Wait",
    });
    await eventually(async () => {
      const child = (await service.client.session.list({ parentID: parent.id })).data[0];
      expect(child).toBeDefined();
      childID = child!.id;
    });
    const parentTurns = modelRequests(service, "scripted");
    service.turns[parentTurns] = {
      text: "First notice received",
      responseGate: parentReply.promise,
    };
    const first = await service.client.session.form.create({
      sessionID: childID,
      title: "Human decision 0",
      metadata: { kind: "question", humanOnly: true },
      fields: [{ key: "choice", type: "string" }],
    });
    await eventually(async () => expect(modelRequests(service, "scripted")).toBe(parentTurns + 1));
    const forms = [
      first,
      ...(await Promise.all(
        Array.from({ length: 128 }, (_, i) =>
          service.client.session.form.create({
            sessionID: childID,
            title: `Human decision ${i + 1}`,
            metadata: { kind: "question", humanOnly: true },
            fields: [{ key: "choice", type: "string" }],
          }),
        ),
      )),
    ];
    await eventually(async () => {
      const notices = await service.client.session.inbox.list({ sessionID: parent.id });
      const delivered = (
        await service.client.message.list({ sessionID: parent.id, type: "synthetic" })
      ).data;
      const overflow = notices.filter(
        (message) =>
          message.type === "synthetic" && message.payload.metadata?.state === "input-overflow",
      );
      const reported = delivered.filter(
        (message) => message.type === "synthetic" && message.metadata?.state === "input-overflow",
      );
      const all = new Map([...overflow, ...reported].map((message) => [message.id, message]));
      expect(all.size).toBe(1);
      expect(JSON.stringify([...all.values()])).toContain("incomplete");
      expect(new Set([...notices, ...delivered].map((message) => message.id)).size).toBe(129);
    }, 15000);
    parentReply.resolve();
    await eventually(async () => {
      expect(await service.client.session.inbox.list({ sessionID: parent.id })).toHaveLength(0);
      expect((await service.client.session.active())[parent.id]).toBeUndefined();
      expect(modelRequests(service, "scripted")).toBe(parentTurns + 2);
    }, 15000);
    const status = toolValue(
      await callTool(service.client, parent.id, "subagent_status", { sessionID: childID }),
    );
    expect(status.attentionOverflow).toBeDefined();
    expect(await service.client.session.form.list({ sessionID: childID })).toHaveLength(129);
    await Promise.all(
      forms.map((form) =>
        service.client.session.form.reply({
          sessionID: childID,
          formID: form.id,
          answer: { choice: "human answer" },
        }),
      ),
    );
    await eventually(async () => {
      const settled = toolValue(
        await callTool(service.client, parent.id, "subagent_status", { sessionID: childID }),
      );
      expect(settled.attentionOverflow).toBeUndefined();
      expect(await service.client.session.form.list({ sessionID: childID })).toHaveLength(0);
    }, 15000);
  } finally {
    parentReply.resolve();
    gate.resolve();
    if (childID)
      await service.client.session
        .interrupt({ sessionID: childID, resume: false })
        .catch(() => undefined);
    await shared.release(service);
  }
}, 60000);

function questionDescription(body: unknown) {
  const tools = record(body).tools;
  if (!Array.isArray(tools)) throw new Error("Model request has no tool catalog");
  for (const entry of tools) {
    if (!entry || typeof entry !== "object" || !("function" in entry)) continue;
    const value = entry.function;
    if (!value || typeof value !== "object") continue;
    const definition = record(value);
    if (definition.name === "question" && typeof definition.description === "string")
      return definition.description;
  }
  throw new Error("Model request has no native question tool description");
}

test("top-level native questions remain human-facing and resume on a direct form reply", async () => {
  const service = await shared();
  let sessionID = "";
  try {
    service.turns[0] = { toolCalls: [askRegion] };
    service.turns[1] = { text: "Top-level session continued after the human answer" };
    const session = await rootSession(service);
    sessionID = session.id;
    await service.client.session.prompt({ sessionID, text: "Ask me which region to use" });
    let formID = "";
    let fieldKey = "";
    let answer: string | string[] = "";
    await eventually(async () => {
      const forms = await service.client.session.form.list({ sessionID });
      expect(forms).toHaveLength(1);
      const form = forms[0]!;
      expect(JSON.stringify(form)).toContain(question);
      expect(JSON.stringify(form)).toContain("North");
      expect(JSON.stringify(form)).toContain("South");
      formID = form.id;
      const field = form.fields[0];
      fieldKey = field.key;
      const selected =
        (field.type === "string" || field.type === "multiselect") && field.options?.[0]?.value
          ? field.options[0].value
          : "North";
      answer = field.type === "multiselect" ? [selected] : selected;
    }, 5000);
    const request = service.model.requests.find((item) => item.model === "scripted");
    if (!request) throw new Error("Missing top-level model request");
    expect(questionDescription(request.body)).not.toContain("delegation parent");
    expect((await service.client.message.list({ sessionID, type: "synthetic" })).data).toHaveLength(
      0,
    );
    expect(await service.client.session.inbox.list({ sessionID })).toHaveLength(0);
    await service.client.session.form.reply({ sessionID, formID, answer: { [fieldKey]: answer } });
    await service.client.experimental.session.wait({ sessionID });
    expect((await service.client.session.form.get({ sessionID, formID })).state.status).toBe(
      "answered",
    );
    expect(JSON.stringify(await service.client.session.context({ sessionID }))).toContain(
      "Top-level session continued after the human answer",
    );
    expect((await service.client.message.list({ sessionID, type: "synthetic" })).data).toHaveLength(
      0,
    );
    expect((await service.client.session.list({ parentID: sessionID })).data).toHaveLength(0);
  } finally {
    if (sessionID)
      await service.client.session.interrupt({ sessionID, resume: false }).catch(() => undefined);
    await shared.release(service);
  }
}, 30_000);

for (const explicitWait of [false, true]) {
  test(`local native question reaches the parent with explicit wait=${explicitWait}`, async () => {
    const source = await shared();
    const target = source;
    const gate = Promise.withResolvers<void>();
    let parentID = "";
    let childID = "";
    let launching: ReturnType<typeof callTool> | undefined;
    try {
      target.worker[0] = {
        responseGate: gate.promise,
        toolCalls: [askRegion],
      };
      target.worker[1] = { text: "Child continued after the answer" };
      const parent = await rootSession(source);
      parentID = parent.id;
      launching = callTool(source.client, parent.id, "subagent", {
        agent: "worker",
        description: "Region selection child",
        prompt: "Ask which region to use",
      });
      void launching.catch(() => undefined);
      await eventually(async () => {
        const child = (await target.client.session.list({ parentID })).data.find(
          (item) => item.agent === "worker",
        );
        expect(child).toBeDefined();
        childID = child!.id;
      });
      const launched = await launching;
      expect(launched).toMatchObject({ status: "completed" });
      expect(launched).toMatchObject({ metadata: { status: "running" } });
      const parentRequests = modelRequests(source, "scripted");
      gate.resolve();
      let formID = "";
      let fieldKey = "";
      let answer: string | string[] = "";
      await eventually(async () => {
        const forms = await target.client.session.form.list({ sessionID: childID });
        expect(forms).toHaveLength(1);
        const form = forms[0]!;
        formID = form.id;
        const field = form.fields[0];
        fieldKey = field.key;
        const selected =
          (field.type === "string" || field.type === "multiselect") && field.options?.[0]?.value
            ? field.options[0].value
            : "North";
        answer = field.type === "multiselect" ? [selected] : selected;
      }, 5000);

      if (explicitWait) {
        const value = toolValue(
          await callTool(source.client, parent.id, "subagent_wait", {
            sessionID: childID,
          }),
        );
        expect(value.status).toBe("pending-input");
        expect(Array.isArray(value.pendingInput)).toBe(true);
        const details = JSON.stringify(value);
        for (const expected of [childID, formID, question, "North", "South", fieldKey])
          expect(details).toContain(expected);
      } else {
        await eventually(async () => {
          const notices = (
            await source.client.message.list({ sessionID: parent.id, type: "synthetic" })
          ).data.filter((item) => item.type === "synthetic" && item.metadata?.requestID === formID);
          expect(notices).toHaveLength(1);
          const notice = notices[0];
          if (notice?.type !== "synthetic") throw new Error("Missing question notice");
          const text = JSON.stringify(notice);
          for (const expected of [
            childID,
            "Region selection child",
            formID,
            question,
            "North",
            "South",
            "Northern region",
            fieldKey,
            "subagent_send",
          ])
            expect(text).toContain(expected);
        }, 5000);
        await eventually(async () => {
          expect(modelRequests(source, "scripted")).toBeGreaterThan(parentRequests);
        }, 5000);
        await Bun.sleep(750);
        const notices = (
          await source.client.message.list({ sessionID: parent.id, type: "synthetic" })
        ).data.filter((item) => item.type === "synthetic" && item.metadata?.requestID === formID);
        expect(notices).toHaveLength(1);
      }

      const workerRequest = target.model.requests.find((item) => item.model === "worker");
      if (!workerRequest) throw new Error("Missing model request");
      expect(questionDescription(workerRequest.body)).toContain("delegation parent");

      const complete = toolValue(
        await callTool(source.client, parent.id, "subagent_status", {
          sessionID: childID,
          formID,
        }),
      );
      expect(
        (
          await callTool(source.client, parent.id, "subagent_send", {
            sessionID: childID,
            formID,
            requestHostID: complete.requestHostID,
            requestSessionID: complete.requestSessionID,
            answer: { [fieldKey]: answer },
          })
        ).status,
      ).toBe("completed");
      if (explicitWait) {
        const waited = toolValue(
          await callTool(source.client, parent.id, "subagent_wait", {
            sessionID: childID,
          }),
        );
        expect(waited.status).toBe("completed");
        const status = await callTool(source.client, parent.id, "subagent_status", {
          sessionID: childID,
        });
        expect(JSON.stringify(status)).toContain("Child continued after the answer");
      }
      await target.client.experimental.session.wait({ sessionID: childID });
      expect(
        (await target.client.session.form.get({ sessionID: childID, formID })).state.status,
      ).toBe("answered");
      expect(JSON.stringify(await target.client.session.context({ sessionID: childID }))).toContain(
        "Child continued after the answer",
      );
      await eventually(async () => {
        const pending = await source.client.session.inbox.list({ sessionID: parent.id });
        expect(
          pending.filter(
            (item) => item.type === "synthetic" && item.payload.metadata?.requestID === formID,
          ),
        ).toHaveLength(0);
      }, 5000);
      for (const request of source.model.requests.filter((item) => item.model === "scripted"))
        expect(questionDescription(request.body)).not.toContain("delegation parent");
      await eventually(async () => {
        const delivered = await source.client.message.list({
          sessionID: parent.id,
          type: "synthetic",
        });
        expect(
          delivered.data.filter(
            (item) =>
              item.type === "synthetic" && item.text.includes("Child continued after the answer"),
          ),
        ).toHaveLength(1);
      });
    } finally {
      gate.resolve();
      if (childID)
        await target.client.session
          .interrupt({ sessionID: childID, resume: false })
          .catch(() => undefined);
      if (parentID)
        await source.client.session
          .interrupt({ sessionID: parentID, resume: false })
          .catch(() => undefined);
      await launching?.catch(() => undefined);
      await shared.release(source);
    }
  }, 30_000);
}

test(`local human-only permission is surfaced but cannot be answered by subagent_send`, async () => {
  const source = await shared({
    workerPermissions: [{ action: "shell", resource: "*", effect: "ask" }],
  });
  const target = source;
  const gate = Promise.withResolvers<void>();
  let childID = "";
  try {
    target.worker[0] = {
      responseGate: gate.promise,
      toolCalls: [{ name: "shell", args: { command: "printf permission-check" } }],
    };
    const parent = await rootSession(source);
    const launched = await callTool(source.client, parent.id, "subagent", {
      agent: "worker",
      description: "Permission child",
      prompt: "Run a restricted command",
    });
    expect(launched.status).toBe("completed");
    await eventually(async () => {
      const child = (await target.client.session.list({ parentID: parent.id })).data.find(
        (item) => item.agent === "worker",
      );
      expect(child).toBeDefined();
      childID = child!.id;
    });
    gate.resolve();
    let permissionID = "";
    await eventually(async () => {
      const permissions = await target.client.permission.list({ sessionID: childID });
      expect(permissions).toHaveLength(1);
      permissionID = permissions[0]!.id;
    }, 5000);
    await eventually(async () => {
      const notices = (
        await source.client.message.list({ sessionID: parent.id, type: "synthetic" })
      ).data.filter(
        (item) => item.type === "synthetic" && item.metadata?.requestID === permissionID,
      );
      expect(notices).toHaveLength(1);
      const text = JSON.stringify(notices[0]);
      for (const expected of [childID, "Permission child", permissionID, "shell"])
        expect(text).toContain(expected);
    }, 5000);
    const attempted = await callTool(source.client, parent.id, "subagent_send", {
      sessionID: childID,
      formID: permissionID,
      answer: { choice: "allow" },
    });
    expect(attempted.status).toBe("error");
    expect(await target.client.permission.list({ sessionID: childID })).toHaveLength(1);
  } finally {
    gate.resolve();
    if (childID)
      await target.client.session
        .interrupt({ sessionID: childID, resume: false })
        .catch(() => undefined);
    await shared.release(source);
  }
}, 30_000);
