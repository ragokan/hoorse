import { expect, test } from "bun:test";
import { improvedPlugin } from "../../test-utils/fixtures";
import { startOpenCode, type OpenCodeConfig } from "../../test-utils/opencode";
import { startFakeModel, type ModelTurn } from "../../test-utils/opencode-model";

const RATE_LIMITED: ModelTurn = { error: { message: "Rate limit reached", status: 429 } };

/**
 * One fake provider per entry, each serving its `scripted` model: `hoorse-test` (the session's
 * model), then `backup` and `spare`. `chain` lists them under `modelFallback` unless it is null.
 */
async function run(
  scripts: { primary: ModelTurn[]; backup: ModelTurn[]; spare?: ModelTurn[] },
  prompts: { text: string; before?: () => Promise<void> }[],
  fallback: { chain: string[] | null; cooldownSeconds?: number },
  ready?: (switchModel: (model: { providerID: string; id: string }) => Promise<void>) => void,
) {
  const primary = startFakeModel({ turns: scripts.primary });
  const backup = startFakeModel({ turns: scripts.backup });
  const spare = startFakeModel({ turns: scripts.spare ?? [] });
  const config: OpenCodeConfig = structuredClone(primary.config);
  config.providers!.backup = structuredClone(backup.config.providers!["hoorse-test"]!);
  config.providers!.spare = structuredClone(spare.config.providers!["hoorse-test"]!);
  const modelFallback = {
    chains: [fallback.chain ?? []],
    cooldownSeconds: fallback.cooldownSeconds ?? 300,
  };
  const server = await startOpenCode({
    config,
    plugins: [
      { package: improvedPlugin, options: fallback.chain === null ? {} : { modelFallback } },
    ],
  });
  try {
    const session = await server.client.session.create({
      location: { directory: server.directory },
    });
    ready?.((model) => server.client.session.switchModel({ sessionID: session.id, model }));
    const answers: { model: string; text: string }[] = [];
    for (const prompt of prompts) {
      await prompt.before?.();
      await server.client.session.prompt({ sessionID: session.id, text: prompt.text });
      await server.client.experimental.session.wait({ sessionID: session.id });
      const messages = await server.client.message.list({ sessionID: session.id });
      const last = messages.data
        .filter((message) => message.type === "assistant")
        .toSorted((a, b) => a.time.created - b.time.created)
        .at(-1);
      answers.push({
        model: last && "model" in last ? `${last.model.providerID}/${last.model.id}` : "none",
        text: JSON.stringify(last),
      });
    }
    const info = await server.client.session.get({ sessionID: session.id });
    const primaries = (model: ReturnType<typeof startFakeModel>) =>
      model.requests.filter((request) => request.kind === "primary").length;
    return {
      answers,
      model: info.model ? `${info.model.providerID}/${info.model.id}` : undefined,
      requests: { primary: primaries(primary), backup: primaries(backup), spare: primaries(spare) },
    };
  } finally {
    await server.stop();
    await Promise.all([primary.stop(), backup.stop(), spare.stop()]);
  }
}

const CHAIN = ["hoorse-test/scripted", "backup/scripted", "spare/scripted"];

test("any error moves on, past every failing model of the chain", async () => {
  const result = await run(
    {
      primary: [RATE_LIMITED],
      backup: [{ error: { message: "Upstream exploded", status: 500 } }],
      spare: [{ text: "Answer from spare" }],
    },
    [{ text: "Hello" }],
    { chain: CHAIN },
  );
  expect(result.answers[0]!.model).toBe("spare/scripted");
  expect(result.answers[0]!.text).toContain("Answer from spare");
  expect(result.requests).toEqual({ primary: 1, backup: 1, spare: 1 });
}, 60_000);

test("the next prompt after the cooldown goes back to the session's own model", async () => {
  const result = await run(
    { primary: [RATE_LIMITED, { text: "Primary is back" }], backup: [{ text: "Backup" }] },
    [{ text: "Hello" }, { text: "Again", before: () => Bun.sleep(1100) }],
    { chain: CHAIN, cooldownSeconds: 1 },
  );
  expect(result.answers.map((answer) => answer.model)).toEqual([
    "backup/scripted",
    "hoorse-test/scripted",
  ]);
  expect(result.answers[1]!.text).toContain("Primary is back");
  expect(result.model).toBe("hoorse-test/scripted");
  expect(result.requests).toEqual({ primary: 2, backup: 1, spare: 0 });
}, 60_000);

test("during the cooldown the session stays on the fallback", async () => {
  const result = await run(
    { primary: [RATE_LIMITED], backup: [{ text: "First" }, { text: "Second" }] },
    [{ text: "Hello" }, { text: "Again" }],
    { chain: CHAIN },
  );
  expect(result.answers.map((answer) => answer.model)).toEqual([
    "backup/scripted",
    "backup/scripted",
  ]);
  expect(result.requests).toEqual({ primary: 1, backup: 2, spare: 0 });
}, 60_000);

test("a model outside every chain keeps OpenCode's own retry", async () => {
  const result = await run(
    { primary: [RATE_LIMITED, { text: "Retried by OpenCode" }], backup: [] },
    [{ text: "Hello" }],
    { chain: ["backup/scripted", "spare/scripted"] },
  );
  expect(result.answers[0]!.model).toBe("hoorse-test/scripted");
  expect(result.answers[0]!.text).toContain("Retried by OpenCode");
  expect(result.requests).toEqual({ primary: 2, backup: 0, spare: 0 });
}, 60_000);
test("a model picked by hand after a fallback stays when the cooldown ends", async () => {
  let pick: (() => Promise<void>) | undefined;
  const result = await run(
    { primary: [RATE_LIMITED], backup: [{ text: "Backup" }], spare: [{ text: "Picked by hand" }] },
    [{ text: "Hello" }, { text: "Again", before: () => pick!() }],
    { chain: CHAIN, cooldownSeconds: 1 },
    (switchModel) => {
      pick = async () => {
        await switchModel({ providerID: "spare", id: "scripted" });
        await Bun.sleep(1100);
      };
    },
  );
  expect(result.answers.map((answer) => answer.model)).toEqual([
    "backup/scripted",
    "spare/scripted",
  ]);
  expect(result.requests).toEqual({ primary: 1, backup: 1, spare: 1 });
}, 60_000);
