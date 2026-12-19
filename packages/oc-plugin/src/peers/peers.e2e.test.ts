import { expect, test } from "bun:test";
import { unlink } from "node:fs/promises";
import { join } from "node:path";
import type { Fixture, FixtureOptions } from "../delegation/fixture-service.js";
import { sharedServices } from "../delegation/shared-service.js";
import { findScriptedCall, messageIDs } from "../delegation/fixture-tools.js";
import { modelRequests, seedPluginRows, settled } from "../delegation/subagent-fixture.js";
import { eventually, reported } from "../../test-utils/fixtures";
import type { ModelTurn } from "../../test-utils/opencode-model.js";
import { parentWorkInput } from "../runtime/input-provenance.js";

const modelKeys = { scripted: "turns", worker: "worker", relay: "relay" } as const;
type Model = keyof typeof modelKeys;

const shared = sharedServices();

/** `fresh`: the case restarts the service, so it gets a boot of its own. */
async function setup(options?: FixtureOptions, receiverID?: string, fresh = false) {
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
}

interface Peer {
  id: string;
  model: Model;
}

function script(service: Fixture, peer: Peer, ...turns: ModelTurn[]) {
  const index = modelRequests(service, peer.model);
  service[modelKeys[peer.model]].splice(index, turns.length, ...turns);
}

function prompt(service: Fixture, peer: Peer, text: string) {
  return service.client.session.prompt({ sessionID: peer.id, text });
}

// Tool arguments live in the fake model, never in the fixture's human input. Reusing the
// subagent fixture's script:<args> user prompt would accidentally grant the very authorization
// the negative cases are testing.
async function invoke(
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

function output(state: Awaited<ReturnType<typeof invoke>>) {
  expect(state).toMatchObject({ status: "completed" });
  if (state.status !== "completed" || state.content[0]?.type !== "text")
    throw new Error("Missing result");
  return JSON.parse(state.content[0].text);
}

function refused(state: Awaited<ReturnType<typeof invoke>>, text: string) {
  expect(
    state.status === "error" || (state.status === "completed" && state.metadata?.error === true),
  ).toBe(true);
  expect(JSON.stringify(state)).toContain(text);
}

function send(service: Fixture, from: Peer, to: Peer, message = "Ready", humanText?: string) {
  return invoke(service, from, "peer_send", { sessionID: to.id, message }, humanText);
}

function status(service: Fixture, from: Peer, to: Peer, humanText?: string) {
  return invoke(service, from, "peer_status", { sessionID: to.id }, humanText);
}

function userRows(service: Fixture, peer: Peer) {
  return service.client.message.list({ sessionID: peer.id, type: "user" });
}

function checkReceipt(service: Fixture, from: Peer, to: Peer, operationID: string) {
  return invoke(service, from, "peer_status", { sessionID: to.id, operationID });
}

function queued(service: Fixture, from: Peer, to: Peer, message: string, human?: string) {
  return invoke(
    service,
    from,
    "peer_send",
    { sessionID: to.id, delivery: "queue", message },
    human,
  );
}

test("a user-run native command grants peer access from its expanded text", async () => {
  const id = "ses_0123456789abcdefghijklmnop";
  const expandedID = "ses_9876543210abcdefghijklmnop";
  const { service, client, a, b, create } = await setup(
    {
      commands: {
        "peer-fixture": { template: "Generated text " + id + " $ARGUMENTS" },
        "peer-shell-fixture": { template: "!`printf '%s%s' ses_9876543210 abcdefghijklmnop`" },
      },
    },
    id,
  );
  try {
    expect(b.id).toBe(id);
    await client.session.command({ sessionID: a.id, name: "peer-fixture", text: "No ID pasted" });
    await settled(service, a.id);
    expect((await userRows(service, a)).data).toMatchObject([
      { type: "user", text: "Generated text " + id + " No ID pasted" },
    ]);
    expect(output(await status(service, a, b))).toMatchObject({ title: "Bob" });
    expect(output(await send(service, a, b))).toMatchObject({ status: "admitted" });
    await settled(service, b.id);
    const expanded = await create("relay", "Shell expansion target", expandedID);
    refused(await status(service, a, expanded), "Ask the user to paste");
    await client.session.command({ sessionID: a.id, name: "peer-shell-fixture", text: "" });
    await settled(service, a.id);
    expect((await userRows(service, a)).data[0]).toMatchObject({ text: expandedID });
    expect(output(await status(service, a, expanded))).toMatchObject({
      title: "Shell expansion target",
    });
  } finally {
    await shared.release(service);
  }
}, 60_000);

test("native children cannot grant access from their own user turns", async () => {
  const { service, client, a, b } = await setup();
  try {
    const title = "Native peer child";
    expect(
      (
        await invoke(service, a, "subagent", {
          agent: "relay",
          prompt: "Parent supplies " + b.id,
          description: title,
        })
      ).status,
    ).toBe("completed");
    const row = (await client.session.list({})).data.find((session) => session.title === title);
    expect(row?.parentID).toBe(a.id);
    if (!row) throw new Error("Missing child " + title);
    const child = { id: row.id, model: "relay" } as const;
    await settled(service, row.id);
    expect((await userRows(service, child)).data[0]).toMatchObject({
      text: expect.stringContaining(b.id),
    });
    refused(
      await status(service, child, b, "Fresh child prompt " + b.id),
      "cannot grant peer access",
    );
    refused(await send(service, child, b), "cannot grant peer access");
    expect(output(await send(service, b, child, "From a root", child.id))).toMatchObject({
      status: "admitted",
    });
    await settled(service, row.id);
    expect(output(await status(service, child, b))).toMatchObject({ title: "Bob" });
  } finally {
    await shared.release(service);
  }
}, 60_000);

test("a native scheduled wake arrives as synthetic input and does not grant peer access", async () => {
  const { service, client, a, b } = await setup();
  try {
    const row = await client.experimental.automation.create({
      sessionID: a.id,
      name: "Peer authorization automation fixture",
      trigger: { type: "at", at: new Date(Date.now() + 1500).toISOString() },
      action: { type: "prompt", prompt: b.id, to: { session: a.id } },
    });
    // OpenCode 2.6.0 admits the wake as a synthetic message, which never counts as the user's text.
    await eventually(
      async () =>
        expect(
          (await service.client.message.list({ sessionID: a.id, type: "synthetic" })).data,
        ).toContainEqual(
          expect.objectContaining({
            text: b.id,
            metadata: expect.objectContaining({
              source: "automation",
              automation: expect.objectContaining({ id: row.id }),
            }),
          }),
        ),
      10_000,
    );
    expect((await userRows(service, a)).data).toEqual([]);
    await settled(service, a.id);
    refused(await send(service, a, b), "Ask the user to paste");
    refused(await status(service, a, b), "Ask the user to paste");
  } finally {
    await shared.release(service);
  }
}, 60_000);

test("synthetic notices, one-shot generation and copied Side chat history do not grant access", async () => {
  const { service, client, a, b, c } = await setup();
  try {
    await prompt(service, a, "Original chat grants " + b.id);
    await settled(service, a.id);
    const fork = await client.session.fork({ sessionID: a.id });
    const side = { id: fork.id, model: a.model };
    expect((await userRows(service, side)).data[0]).toMatchObject({
      text: "Original chat grants " + b.id,
    });
    refused(await status(service, side, b), "Ask the user to paste");

    // /btw sends a one-shot native session.generate request, not a chat prompt.
    await client.session.generate({ sessionID: side.id, prompt: "Side question " + c.id });
    expect(JSON.stringify((await userRows(service, side)).data)).not.toContain(c.id);
    refused(await status(service, side, c), "Ask the user to paste");

    for (const metadata of [undefined, { source: "subagent", childID: c.id, state: "completed" }]) {
      await client.session.synthetic({
        sessionID: side.id,
        text: "Notice " + c.id,
        metadata,
        resume: true,
      });
      await settled(service, side.id);
      refused(await send(service, side, c), "Ask the user to paste");
    }
    expect(output(await status(service, side, b, "Pasted in Side chat " + b.id))).toMatchObject({
      title: "Bob",
    });
  } finally {
    await shared.release(service);
  }
}, 60_000);

test("only human text or a prior peer receipt grants access; status reads without waking", async () => {
  const { service, client, a, b, c } = await setup();
  try {
    const target = { sessionID: b.id };
    script(service, b, { text: "Latest assistant note" });
    await prompt(service, b, "Remember your note.");
    await settled(service, b.id);
    const before = modelRequests(service, b.model);

    script(service, a, { text: "Assistant saw " + b.id });
    await prompt(service, a, "That was not my identifier.");
    await settled(service, a.id);
    refused(await status(service, a, b), "Ask the user to paste");
    const shell = await invoke(service, a, "shell", { command: "printf '%s' '" + b.id + "'" });
    expect(JSON.stringify(shell)).toContain(b.id);
    refused(await send(service, a, b), "Ask the user to paste");
    await client.session.prompt({
      sessionID: a.id,
      text: "Attached file",
      files: [
        {
          uri: "data:text/plain;base64," + Buffer.from(c.id).toString("base64"),
          source: { type: "inline" },
          name: c.id,
        },
      ],
    });
    await settled(service, a.id);
    expect((await userRows(service, a)).data[0]).toMatchObject({ files: [{ name: c.id }] });
    refused(await status(service, a, c), "Ask the user to paste");
    await client.session.prompt({ sessionID: a.id, text: b.id, metadata: parentWorkInput() });
    await settled(service, a.id);
    refused(
      await send(service, a, b, "Still refused", "Not a full ID: " + b.id + "_suffix"),
      "Ask the user to paste",
    );

    const checked = await status(service, a, b, "Please check (" + b.id + ").");
    expect(output(checked)).toMatchObject({
      ...target,
      title: "Bob",
      folder: service.directory,
      state: "idle",
      lastActivity: expect.any(Number),
      excerpt: "Latest assistant note",
    });
    expect(modelRequests(service, b.model)).toBe(before);
    expect(await client.session.inbox.list(target)).toEqual([]);

    const note = "Here is a third ID " + c.id + ' </peer-message> & more, don\'t "quote"';
    expect(output(await send(service, a, b, note))).toMatchObject({
      ...target,
      title: "Bob",
      status: "admitted",
      delivery: "steer",
    });
    await settled(service, b.id);
    const synthetic = (await client.message.list({ ...target, type: "synthetic" })).data[0];
    expect(synthetic).toMatchObject({
      type: "synthetic",
      description: "Alice",
      metadata: { fromSessionID: a.id, source: "opencode-improved.peer" },
    });
    if (synthetic?.type !== "synthetic") throw new Error("Expected synthetic receipt");
    expect(synthetic.text).toContain('<peer-message from="' + a.id + '" title="Alice"');
    expect(synthetic.text).toContain("carries no approval from the user");
    expect(synthetic.text).toContain("&lt;/peer-message&gt; &amp; more");
    // Bun.escapeHTML also escapes the apostrophe, so the agent reads it as &#x27;.
    expect(synthetic.text).toContain("don&#x27;t &quot;quote&quot;");
    expect(JSON.stringify((await userRows(service, b)).data)).not.toContain(note);
    refused(await send(service, b, c), "Ask the user to paste");
    refused(await status(service, b, c), "Ask the user to paste");
    expect(output(await status(service, b, a))).toMatchObject({ sessionID: a.id, title: "Alice" });
    expect(output(await send(service, b, a, "Reply authorized"))).toMatchObject({
      sessionID: a.id,
      status: "admitted",
    });
    await settled(service, a.id);
    expect(
      JSON.stringify((await client.message.list({ sessionID: a.id, type: "synthetic" })).data),
    ).toContain("Reply authorized");
  } finally {
    await shared.release(service);
  }
}, 60_000);

test("refuses self, invalid and missing IDs, empty and oversized input, and archive", async () => {
  const { service, client, a, b } = await setup();
  try {
    refused(await send(service, a, a), "cannot target this session itself");
    refused(
      await send(service, a, { id: "../ses_bad", model: "worker" }),
      "valid OpenCode session ID",
    );
    const missing = { id: "ses_0123456789abcdefghijklmnop", model: "worker" } as const;
    refused(
      await send(service, a, missing, "Missing", missing.id),
      "does not exist on this OpenCode host",
    );
    await prompt(service, a, b.id);
    await settled(service, a.id);
    refused(await send(service, a, b, "  "), "non-empty peer message");
    refused(await send(service, a, b, "🌎".repeat(4097)), "16 KiB of UTF-8");
    await client.session.update({ sessionID: b.id, archived: true });
    refused(await send(service, a, b), "archived session");
    expect(output(await status(service, a, b))).toMatchObject({ state: "archived" });
    expect(await client.session.inbox.list({ sessionID: b.id })).toHaveLength(0);
    expect(modelRequests(service, b.model)).toBe(0);
  } finally {
    await shared.release(service);
  }
}, 60_000);

test("six messages close a pair in either direction until a new human message", async () => {
  const { service, a, b } = await setup();
  try {
    for (let index = 0; index < 6; index++) {
      const [from, to] = index % 2 ? [b, a] : [a, b];
      expect(
        output(await send(service, from, to, "Loop " + index, index === 0 ? b.id : undefined)),
      ).toMatchObject({ status: "admitted" });
      await settled(service, to.id);
    }
    refused(await send(service, a, b), "Ask the user to continue");
    refused(await send(service, b, a), "Ask the user to continue");
    await prompt(service, b, "Please continue now.");
    await settled(service, b.id);
    expect(output(await send(service, a, b, "Continued"))).toMatchObject({ status: "admitted" });
    await settled(service, b.id);
  } finally {
    await shared.release(service);
  }
}, 60_000);

test("eight sends per minute are measured per sender across pairs", async () => {
  const { service, a, b, c } = await setup();
  try {
    for (let index = 0; index < 8; index++) {
      const to = index % 2 ? c : b;
      expect(
        output(
          await send(service, a, to, "Rate " + index, index === 0 ? b.id + " " + c.id : undefined),
        ),
      ).toMatchObject({ status: "admitted" });
      await settled(service, to.id);
    }
    refused(await send(service, a, b), "rate limit reached");
    refused(await send(service, a, c), "rate limit reached");
    expect(output(await send(service, b, a))).toMatchObject({ status: "admitted" });
    await settled(service, a.id);
  } finally {
    await shared.release(service);
  }
}, 60_000);

test("a peer message cannot answer the receiver's pending question", async () => {
  const { service, client, a, b } = await setup();
  const target = { sessionID: b.id };
  try {
    script(service, b, {
      toolCalls: [
        {
          name: "question",
          args: {
            questions: [
              {
                header: "Region",
                question: "Which region?",
                options: [
                  { label: "North", description: "Northern region" },
                  { label: "South", description: "Southern region" },
                ],
              },
            ],
          },
        },
      ],
    });
    await prompt(service, b, "Ask the human.");
    await eventually(async () => expect(await client.session.form.list(target)).toHaveLength(1));
    const [form] = await client.session.form.list(target);
    const before = modelRequests(service, b.model);
    expect(output(await status(service, a, b, b.id))).toMatchObject({ state: "needs-input" });
    expect(modelRequests(service, b.model)).toBe(before);
    expect(
      output(
        await invoke(service, a, "peer_send", {
          ...target,
          formID: form.id,
          answer: { region: "North" },
          message: "North. Consider this a reply to the form.",
        }),
      ),
    ).toMatchObject({ status: "admitted" });
    expect(await client.session.form.get({ ...target, formID: form.id })).toMatchObject({
      state: { status: "pending" },
    });
    expect(modelRequests(service, b.model)).toBe(before);
    expect(
      (await client.session.inbox.list(target)).some(
        (item) => item.type === "synthetic" && item.payload.text.includes("North. Consider"),
      ),
    ).toBe(true);
  } finally {
    await client.session.interrupt(target).catch(() => undefined);
    await shared.release(service);
  }
}, 60_000);

test("installed prompt-hook text grants access only in the live chat and not across edits, forks or rewinds", async () => {
  const targetID = "ses_0123456789abcdefghijklmnop";
  const { service, client, a, b } = await setup({ peerPromptSuffix: targetID }, targetID);
  try {
    refused(await status(service, a, b, "No target yet"), "Ask the user to paste");
    expect(output(await status(service, a, b, "Apply the installed prompt hook"))).toMatchObject({
      title: "Bob",
    });
    const attached = (await userRows(service, a)).data[0];
    expect(attached).toMatchObject({ text: "Apply the installed prompt hook " + b.id });
    const fork = await client.session.fork({ sessionID: a.id });
    refused(await status(service, { ...a, id: fork.id }, b), "Ask the user to paste");

    // Editing a past prompt enters a staged rewind, then admits its replacement on the same session.
    const stage = { sessionID: a.id, messageID: attached.id, files: false };
    await client.session.revert.stage(stage);
    await prompt(service, a, "Edited prompt without a target");
    await settled(service, a.id);
    refused(await status(service, a, b), "Ask the user to paste");
    expect(output(await status(service, a, b, "Apply the installed prompt hook"))).toMatchObject({
      title: "Bob",
    });
    const replaced = (await userRows(service, a)).data[0];
    await client.session.revert.stage({ ...stage, messageID: replaced.id });
    await client.session.revert.commit({ sessionID: a.id });
    refused(await status(service, a, b), "Ask the user to paste");
  } finally {
    await shared.release(service);
  }
}, 60_000);

test("a stored legacy child link is ignored: the quiet helper reads as a root session", async () => {
  const { service, a, b } = await setup({ problems: true }, undefined, true);
  try {
    await service.stopForRestart();
    seedPluginRows(service, {
      ["delegation/link/child/" + b.id]: {
        parentSessionID: "ses_historical_parent",
        operationID: "historical",
        logicalDepth: 1,
      },
    });
    await service.restart();
    expect((await service.client.session.get({ sessionID: b.id })).parentID).toBeUndefined();
    // The link once made Bob a quiet child that could grant nothing; now a pasted ID grants as for any root.
    expect(output(await status(service, b, a, "Literal " + a.id))).toMatchObject({
      title: "Alice",
    });
    expect(output(await send(service, a, b, "Reply welcome", b.id))).toMatchObject({
      status: "admitted",
    });
    await settled(service, b.id);
    const { problems } = await reported(service.client, service.directory);
    // The harness intentionally fails native Claude launches; the catalog can report that here.
    expect(
      problems.filter(
        ({ code, message }) =>
          code !== "claude.catalog" || !message.includes("reason=native_probe_failed"),
      ),
    ).toEqual([]);
  } finally {
    await shared.release(service);
  }
}, 60_000);

test("cancelling an undelivered inbox item grants nothing across restart and does not replace prior delivery", async () => {
  const { service, a, b } = await setup(undefined, undefined, true);
  async function cancelWhileBusy() {
    const release = Promise.withResolvers<void>();
    const { client } = service;
    const target = { sessionID: b.id };
    try {
      const before = modelRequests(service, b.model);
      script(service, b, { responseGate: release.promise, text: "Busy fixture finished" });
      await prompt(service, b, "Hold a turn");
      await eventually(async () => expect(modelRequests(service, b.model)).toBe(before + 1));
      const sent = output(await queued(service, a, b, "Cancelled before delivery"));
      expect(sent.status).toBe("admitted");
      expect(typeof sent.operationID).toBe("string");
      expect(output(await checkReceipt(service, a, b, sent.operationID))).toMatchObject({
        receipt: { status: "pending" },
      });
      await client.session.inbox.cancel({ ...target, inboxID: sent.operationID });
      expect(output(await checkReceipt(service, a, b, sent.operationID))).toMatchObject({
        receipt: { status: "not-observed" },
      });
      const history = await client.message.list({ ...target, type: "synthetic" });
      expect(history.data.some((item) => item.id === sent.operationID)).toBe(false);
    } finally {
      release.resolve();
      await settled(service, b.id);
    }
  }
  try {
    await prompt(service, a, b.id);
    await settled(service, a.id);
    await cancelWhileBusy();
    await service.restart();
    refused(await status(service, b, a), "Ask the user to paste");
    expect(
      output(await send(service, a, b, "Delivered before the next cancellation")),
    ).toMatchObject({ status: "admitted" });
    await settled(service, b.id);
    await cancelWhileBusy();
    expect(output(await status(service, b, a))).toMatchObject({ title: "Alice" });
  } finally {
    await shared.release(service);
  }
}, 60_000);

test("native archive during held admission cancels the pending message without waking or granting a reply", async () => {
  const { service, client, a, b } = await setup({ gateSynthetic: "admission" });
  const reached = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const gate = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch() {
      reached.resolve();
      await release.promise;
      return new Response(null, { status: 204 });
    },
  });
  const marker = join(service.root, "synthetic-gate");
  try {
    await Bun.write(marker, gate.url.href);
    const attempt = send(service, a, b, "Do not wake the archived target", b.id);
    const target = { sessionID: b.id };
    try {
      await reached.promise;
      await client.session.update({ ...target, archived: true });
      await unlink(marker);
    } finally {
      release.resolve();
    }
    const sent = output(await attempt);
    expect(sent).toMatchObject({
      status: "archived",
      reason: expect.stringContaining("Target was archived"),
    });
    expect(output(await checkReceipt(service, a, b, sent.operationID))).toMatchObject({
      receipt: { status: "archived" },
    });
    expect(await client.session.inbox.list(target)).toEqual([]);
    expect((await client.message.list({ ...target, type: "synthetic" })).data).toEqual([]);
    expect(modelRequests(service, b.model)).toBe(0);
    await client.session.update({ ...target, archived: false });
    refused(await status(service, b, a), "Ask the user to paste");
  } finally {
    release.resolve();
    await gate.stop(true);
    await shared.release(service);
  }
}, 60_000);

test("lost wake acknowledgment exposes a durable receipt across restart and counts once", async () => {
  const { service, a, b } = await setup({ dropPeerWakeAck: true }, undefined, true);
  try {
    const first = output(await send(service, a, b, "Repeatable text", b.id));
    expect(first.status).toBe("uncertain");
    expect(typeof first.operationID).toBe("string");
    await settled(service, b.id);
    // The first lost acknowledgement waited out the plugin's timeout; the one after the restart is
    // lost at once, so the case does not wait it out twice.
    await Bun.write(join(service.root, "peer-ack-mode"), "reset");
    await service.restart();
    const before = modelRequests(service, b.model);
    for (let read = 0; read < 2; read++) {
      expect(output(await checkReceipt(service, a, b, first.operationID))).toMatchObject({
        receipt: { operationID: first.operationID, status: "delivered" },
      });
    }
    expect(modelRequests(service, b.model)).toBe(before);
    expect(output(await status(service, b, a))).toMatchObject({ title: "Alice" });
    const ids = new Set([first.operationID]);
    for (let count = 0; count < 5; count++) {
      const next = output(await send(service, a, b, "Repeatable text"));
      // The fixture drops its first wake acknowledgement once per process, including after restart.
      expect(next.status).toBe(count === 0 ? "uncertain" : "admitted");
      ids.add(next.operationID);
      await settled(service, b.id);
    }
    expect(ids.size).toBe(6);
    expect(
      (await service.client.message.list({ sessionID: b.id, type: "synthetic" })).data.filter(
        (row) => ids.has(row.id),
      ),
    ).toHaveLength(6);
    refused(await send(service, a, b), "loop limit");
  } finally {
    await shared.release(service);
  }
}, 60_000);

async function cancelAtWake(afterCheck: boolean) {
  const { service, client, a, b } = await setup(
    afterCheck ? { gateSynthetic: "wake" } : { peerLookupFault: "hold" },
  );
  const reached = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const gate = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch() {
      reached.resolve();
      await release.promise;
      return new Response(null, { status: 204 });
    },
  });
  try {
    await Bun.write(
      join(service.root, afterCheck ? "synthetic-gate" : "peer-lookup-gate"),
      gate.url.href,
    );
    const attempt = send(service, a, b, "Cancel around the final inbox check", b.id);
    const target = { sessionID: b.id };
    let id: string;
    try {
      await reached.promise;
      const inbox = await client.session.inbox.list(target);
      expect(inbox).toHaveLength(1);
      id = inbox[0].id;
      await client.session.inbox.cancel({ ...target, inboxID: id });
    } finally {
      release.resolve();
    }
    const result = output(await attempt);
    if (afterCheck) {
      expect(result).toMatchObject({ status: "admitted", operationID: id });
      await settled(service, b.id);
      expect(output(await checkReceipt(service, a, b, id))).toMatchObject({
        receipt: { status: "delivered" },
      });
      expect(output(await status(service, b, a))).toMatchObject({ title: "Alice" });
      return;
    }
    expect(result).toMatchObject({ status: "uncertain", operationID: id });
    expect(output(await checkReceipt(service, a, b, id))).toMatchObject({
      receipt: { status: "not-observed" },
    });
    expect(await client.session.inbox.list(target)).toEqual([]);
    expect(modelRequests(service, b.model)).toBe(0);
    refused(await status(service, b, a), "Ask the user to paste");
  } finally {
    release.resolve();
    await gate.stop(true);
    await shared.release(service);
  }
}

test(
  "cancellation before the last inbox check does not wake or re-admit the note",
  () => cancelAtWake(false),
  60_000,
);
test(
  "cancellation after the last inbox check can race native wake, and documented reply rights follow actual delivery",
  () => cancelAtWake(true),
  60_000,
);

test("a reserved receipt delivered after the post-write lookup is lost grants reply after restart", async () => {
  const { service, a, b } = await setup({ peerLookupFault: "drop" }, undefined, true);
  try {
    await prompt(service, a, b.id);
    await settled(service, a.id);
    for (let count = 0; count < 5; count++)
      expect(output(await send(service, a, b))).toMatchObject({ status: "uncertain" });
    const sent = output(await send(service, a, b, "Last reservation before restart"));
    expect(sent).toMatchObject({ status: "uncertain" });
    expect(modelRequests(service, b.model)).toBe(0);
    await service.restart();
    // An unrelated synthetic wake promotes the pending receipt without resetting either quota.
    await service.client.session.synthetic({ sessionID: b.id, text: "Wake the fixture" });
    await settled(service, b.id);
    expect(output(await checkReceipt(service, a, b, sent.operationID))).toMatchObject({
      receipt: { status: "delivered" },
    });
    expect(output(await status(service, b, a))).toMatchObject({ title: "Alice" });
    refused(await send(service, b, a), "loop limit");
  } finally {
    await shared.release(service);
  }
}, 60_000);

test("a staged rewind leaves a peer message pending without waking or modifying the rewind", async () => {
  const { service, client, a, b } = await setup();
  try {
    const input = await prompt(service, b, "Stage a rewind here");
    await settled(service, b.id);
    const before = modelRequests(service, b.model);
    const target = { sessionID: b.id };
    await client.session.revert.stage({ ...target, messageID: input.id, files: false });
    const sent = output(await send(service, a, b, "Wait for the rewind", b.id));
    expect(sent).toMatchObject({
      status: "pending",
      reason: expect.stringContaining("staged rewind"),
    });
    expect(output(await checkReceipt(service, a, b, sent.operationID))).toMatchObject({
      receipt: { status: "pending" },
    });
    expect(modelRequests(service, b.model)).toBe(before);
    expect((await client.session.get(target)).revert?.messageID).toBe(input.id);
    await client.session.revert.clear(target);
    await settled(service, b.id);
    expect(output(await checkReceipt(service, a, b, sent.operationID))).toMatchObject({
      receipt: { status: "delivered" },
    });
  } finally {
    await shared.release(service);
  }
}, 60_000);

test("reply rights require the matching live delivery in the original receiving session", async () => {
  const { service, client, a, b } = await setup();
  try {
    const sent = output(await send(service, a, b, "Proof in this chat", b.id));
    expect(sent.status).toBe("admitted");
    await settled(service, b.id);
    expect(output(await status(service, b, a))).toMatchObject({ title: "Alice" });
    const fork = await client.session.fork({ sessionID: b.id });
    refused(await status(service, { ...b, id: fork.id }, a), "Ask the user to paste");
    const target = { sessionID: b.id };
    await client.session.revert.stage({ ...target, messageID: sent.operationID, files: false });
    await client.session.revert.commit(target);
    expect(output(await checkReceipt(service, a, b, sent.operationID))).toMatchObject({
      receipt: { status: "not-observed" },
    });
    refused(await status(service, b, a), "Ask the user to paste");
  } finally {
    await shared.release(service);
  }
}, 60_000);
