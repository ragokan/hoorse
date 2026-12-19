import { expect, test } from "bun:test";
import { isRecord } from "../../shared/record";
import { provenanceFixture, pluginRPC, provenanceState } from "./fixtures/provenance";
import { until } from "./isolated";

// These tests seed only the durable spent budget. They exercise native admission
// and real delegation tools, not actual Claude quota refusal. The existing native
// auto-resume-budget suite proves the three-attempt exhaustion that precedes this.
// Keep expected metadata inline so the exact pre-fix commit can run these regressions.
const automatic = (kind: string) => ({ opencodeImprovedInput: { type: "automatic", kind } });
const parentWork = { opencodeImprovedInput: { type: "parent-work", kind: "parent-send" } };

for (const delivery of ["steer", "queue"] as const) {
  test(`local subagent_send (${delivery}) marks parent work and resets a spent budget`, async () => {
    const fixture = await provenanceFixture();
    const { source, destination } = fixture;
    try {
      const parent = await source.client.session.create({
        location: { directory: source.directory },
      });
      expect(
        (
          await fixture.tool(parent.id, "subagent", {
            agent: "worker",
            description: "Provenance child",
            prompt: "Complete the original task",
          })
        ).status,
      ).toBe("completed");
      const child = (await destination.client.session.list()).data.find(
        (session) => session.agent === "worker",
      );
      if (!child) throw new Error("No native delegated child");
      await destination.client.experimental.session.wait({ sessionID: child.id });
      const spent = await pluginRPC(destination, "fixture.provenance.seed", {
        sessionID: child.id,
      });
      expect((await provenanceState(destination, child.id)).chain).toEqual(spent);

      expect(
        (
          await fixture.tool(parent.id, "subagent_send", {
            sessionID: child.id,
            prompt: "New work explicitly assigned by the parent",
            delivery,
          })
        ).status,
      ).toBe("completed");
      await destination.client.experimental.session.wait({ sessionID: child.id });
      const history = await destination.client.session.context({ sessionID: child.id });
      const input = history.findLast((message) => message.type === "user");
      // Absence of an automatic marker is insufficient: parent work must be explicit.
      expect(input?.metadata).toMatchObject(parentWork);
      const observed = await provenanceState(destination, child.id);
      expect(observed.prompts.at(-1)).toMatchObject({
        messageID: input!.id,
        metadata: parentWork,
      });
      expect(observed.chain).toEqual({ generation: input!.id, attempts: 0 });
      const initial = history.find((message) => message.type === "user");
      // Only the turn stamp (events.ts): no provenance marker, a prompt is not automatic work.
      expect(initial?.metadata).toEqual({ turnID: initial!.id });
      expect(initial).toMatchObject({
        text: expect.stringContaining("Complete the original task"),
      });
      expect((await destination.client.session.get({ sessionID: child.id })).outcome).toBe(
        "succeeded",
      );
      expect(fixture.model.requests.filter((request) => request.model === "worker")).toHaveLength(
        2,
      );
    } finally {
      await fixture.close();
    }
  }, 60_000);
}

// The kinds themselves are classified by isNewWorkInput (src/runtime/input-provenance.test.ts);
// this proves a prompt's metadata reaches the real prompt hook.
test("review A1-R: native prompt admission preserves a spent budget for automatic input", async () => {
  const fixture = await provenanceFixture();
  const { source } = fixture;
  try {
    const session = await source.client.session.create({
      location: { directory: source.directory },
    });
    const spent = await pluginRPC(source, "fixture.provenance.seed", {
      sessionID: session.id,
    });
    await source.client.session.prompt({
      sessionID: session.id,
      text: "Internal completion input is not a new user assignment",
      metadata: automatic("completion"),
    });
    await source.client.experimental.session.wait({ sessionID: session.id });
    const observed = await provenanceState(source, session.id);
    // This route must reach the real prompt hook; synthetic-only coverage can
    // pass hollow-green on native versions that bypass that hook for synthetics.
    expect(observed.prompts).toHaveLength(1);
    expect(observed.prompts[0].metadata).toMatchObject(automatic("completion"));
    expect((await source.client.session.get({ sessionID: session.id })).outcome).toBe("succeeded");
    expect(observed.chain).toEqual(spent);
  } finally {
    await fixture.close();
  }
}, 60_000);

test("review A1-R: a real native synthetic continuation preserves the spent budget", async () => {
  const fixture = await provenanceFixture();
  const { source } = fixture;
  try {
    const session = await source.client.session.create({
      location: { directory: source.directory },
    });
    const spent = await pluginRPC(source, "fixture.provenance.seed", {
      sessionID: session.id,
    });
    await source.client.session.synthetic({
      sessionID: session.id,
      text: "A plugin automatic continuation",
      description: "Automatic continuation",
      metadata: automatic("plugin"),
    });
    await source.client.experimental.session.wait({ sessionID: session.id });
    const history = await source.client.session.context({ sessionID: session.id });
    expect(history.find((message) => message.type === "synthetic")?.metadata).toMatchObject(
      automatic("plugin"),
    );
    expect((await provenanceState(source, session.id)).chain).toEqual(spent);
  } finally {
    await fixture.close();
  }
}, 60_000);

test("review A1-R: a real native scheduled wake preserves the spent budget", async () => {
  const fixture = await provenanceFixture();
  const { source } = fixture;
  try {
    const session = await source.client.session.create({
      location: { directory: source.directory },
    });
    const spent = await pluginRPC(source, "fixture.provenance.seed", {
      sessionID: session.id,
    });
    const row = await source.client.experimental.automation.create({
      sessionID: session.id,
      name: "Private provenance scheduled wake",
      trigger: { type: "at", at: new Date(Date.now() + 500).toISOString() },
      action: { type: "prompt", prompt: "Native scheduled work is not a new user assignment" },
    });
    // OpenCode 2.6.0 delivers the wake as a synthetic message, which runs no prompt hook.
    const wake = async () =>
      (await source.client.session.context({ sessionID: session.id })).find((message) => {
        const automation = message.metadata?.automation;
        return isRecord(automation) && automation.id === row.id;
      });
    await until(async () => (await wake()) !== undefined);
    await source.client.experimental.session.wait({ sessionID: session.id });
    expect(await wake()).toMatchObject({
      type: "synthetic",
      metadata: { source: "automation", automation: { id: row.id, run: 1 } },
    });
    const observed = await provenanceState(source, session.id);
    expect(observed.chain).toEqual(spent);
    expect(observed.prompts).toEqual([]);
  } finally {
    await fixture.close();
  }
}, 60_000);

test("review A1-R: an actual unmarked user prompt still resets the spent budget", async () => {
  const fixture = await provenanceFixture();
  const { source } = fixture;
  try {
    const session = await source.client.session.create({
      location: { directory: source.directory },
    });
    await pluginRPC(source, "fixture.provenance.seed", { sessionID: session.id });
    await source.client.session.prompt({
      sessionID: session.id,
      text: "A genuine new user request",
    });
    await source.client.experimental.session.wait({ sessionID: session.id });
    const observed = await provenanceState(source, session.id);
    expect(observed.prompts).toHaveLength(1);
    expect(observed.chain).toEqual({
      generation: observed.prompts[0].messageID,
      attempts: 0,
    });
  } finally {
    await fixture.close();
  }
}, 60_000);
