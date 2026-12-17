import { expect, test } from "bun:test";
import { startIsolated, until } from "./isolated";

interface Row {
  type: string;
  metadata?: Record<string, unknown>;
}

test("native one-shot automations wake through synthetic input and idle Stop does not cancel them", async () => {
  const service = await startIsolated();
  try {
    await service.claudeReady();
    const session = await service.claudeSession({ title: "Native schedule contract" });
    const at = new Date(Date.now() + 1500).toISOString();
    const created = (
      await service.call("/api/experimental/automation", {
        sessionID: session,
        name: "Native scheduled resume probe",
        trigger: { type: "at", at },
        action: {
          type: "prompt",
          prompt: "Automatic quota recovery probe. Resume the interrupted work.",
        },
      })
    ).data;
    expect(created.status).toBe("active");
    expect(created.nextDueAt).toBe(Date.parse(at));
    await until(async () => {
      const row = (await service.call(`/api/experimental/automation/${created.id}`)).data;
      return row.status === "done" && row.lastOutcome === "fired";
    });
    await service.call(`/api/experimental/session/${session}/wait`, {});
    const messages = (await service.call(`/api/session/${session}/message`)).data;
    // OpenCode 2.6.0 admits the wake as synthetic input, not as a user prompt.
    expect(messages.some((message: Row) => message.type === "user")).toBe(false);
    expect(
      messages.some(
        (message: Row) => message.type === "synthetic" && message.metadata?.source === "automation",
      ),
    ).toBe(true);
    expect((await service.call(`/api/session/${session}`)).data.outcome).toBe("succeeded");

    const pending = (
      await service.call("/api/experimental/automation", {
        sessionID: session,
        name: "Idle Stop contract probe",
        trigger: { type: "at", at: "in 90 minutes" },
        action: { type: "prompt", prompt: "Automatic quota recovery probe." },
      })
    ).data;
    expect(pending.nextDueAt - Date.now()).toBeGreaterThan(5_399_000);
    expect(pending.nextDueAt - Date.now()).toBeLessThanOrEqual(5_400_000);
    await service.call(`/api/session/${session}/interrupt`, {});
    expect((await service.call(`/api/experimental/automation/${pending.id}`)).data.status).toBe(
      "active",
    );
    await service.restart();
    const recovered = (await service.call(`/api/experimental/automation/${pending.id}`)).data;
    expect(recovered.status).toBe("active");
    expect(recovered.nextDueAt).toBe(pending.nextDueAt);
  } finally {
    await service.cleanup();
  }
}, 60_000);
