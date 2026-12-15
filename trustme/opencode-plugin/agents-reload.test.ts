import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { awaitLocationActivation, startOpenCode } from "../../test-utils/opencode";
import { startFakeModel } from "../../test-utils/opencode-model";
import { watchTrustmeAgents } from "./src/agents/register";

const plugin = pathToFileURL(import.meta.dir).href;
// The reload line lives in the plugin's index.ts at integration; the test loads the same watcher beside the plugin.
const reloader = pathToFileURL(join(import.meta.dir, "test-fixtures", "reload")).href;

function entry(variant: string, instructions: string): Record<string, unknown> {
  return {
    id: "helper-alex",
    name: "Helper",
    model: `hoorse-test/scripted#${variant}`,
    instructions,
    permissions: [{ action: "*", resource: "*", effect: "ask" }],
    browser: false,
    google: { gmail: false, calendar: false },
    messageAgents: [],
  };
}

/** What the app's daemon does: a temp file renamed over trustme-agents.json. */
function replaceEntries(file: string, directory: string, value: Record<string, unknown>) {
  const temporary = `${file}.tmp`;
  writeFileSync(temporary, JSON.stringify({ agents: { [directory]: value } }), { mode: 0o600 });
  renameSync(temporary, file);
}

test("watchTrustmeAgents reloads once per burst of changes to the file, not for other files, and stops", async () => {
  const dir = mkdtempSync(join(tmpdir(), "trustme-watch-"));
  const file = join(dir, "trustme-agents.json");
  writeFileSync(file, "{}");
  // The platform may still be reporting the file's creation; let that settle before watching.
  await Bun.sleep(300);
  let reloads = 0;
  const stop = watchTrustmeAgents(async () => void reloads++, {
    file,
    delayMs: 30,
    log: () => undefined,
  });
  try {
    writeFileSync(join(dir, "other.json"), "{}");
    await Bun.sleep(150);
    expect(reloads).toBe(0);
    writeFileSync(file, "{ }");
    writeFileSync(file, "{  }");
    replaceEntries(file, "/srv/a/helper-alex", entry("low", "x"));
    await Bun.sleep(250);
    expect(reloads).toBe(1);
    stop();
    writeFileSync(file, "{}");
    await Bun.sleep(150);
    expect(reloads).toBe(1);
  } finally {
    stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a model, thinking-level and instructions change in trustme-agents.json reaches the next turn without a restart", async () => {
  const model = startFakeModel({ turns: [{ text: "First." }, { text: "Second." }] });
  const configRoot = mkdtempSync(join(tmpdir(), "trustme-reload-config-"));
  const configDir = join(configRoot, "opencode");
  const agentDir = join(configRoot, "agents", "helper-alex");
  const entries = join(configDir, "trustme-agents.json");
  const config = structuredClone(model.config) as typeof model.config & {
    providers: Record<string, { models?: Record<string, { variants?: Array<{ id: string }> }> }>;
  };
  config.providers["hoorse-test"]!.models!.scripted!.variants = [{ id: "high" }, { id: "low" }];
  mkdirSync(configDir, { recursive: true });
  mkdirSync(agentDir, { recursive: true });
  writeFileSync(
    join(configDir, "opencode.json"),
    JSON.stringify({ ...config, update: "disable", plugins: [plugin, reloader] }),
  );
  replaceEntries(entries, agentDir, entry("high", "Original fixture instructions."));
  writeFileSync(join(agentDir, "opencode.json"), JSON.stringify({ default_agent: "helper-alex" }));
  let service: Awaited<ReturnType<typeof startOpenCode>> | undefined;
  try {
    service = await startOpenCode({
      config,
      plugins: [plugin, reloader],
      plain: {
        env: {
          XDG_CONFIG_HOME: configRoot,
          OPENCODE_CONFIG_DIR: configDir,
          OPENCODE_DISABLE_PROJECT_CONFIG: undefined,
        },
      },
    });
    const location = { directory: agentDir };
    const session = await service.client.session.create({ location });
    await awaitLocationActivation(
      { client: service.client, directory: agentDir },
      { pluginID: "trustme" },
    );
    const helper = async () =>
      (await service!.client.agent.list({ location })).data.find(
        (agent) => agent.id === "helper-alex",
      );
    expect((await helper())?.model).toMatchObject({ variant: "high" });

    await service.client.session.prompt({ sessionID: session.id, text: "First turn." });
    await service.client.experimental.session.wait({ sessionID: session.id });

    replaceEntries(entries, agentDir, entry("low", "Edited fixture instructions."));
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline && (await helper())?.model?.variant !== "low")
      await Bun.sleep(100);
    expect(await helper()).toMatchObject({
      model: { providerID: "hoorse-test", id: "scripted", variant: "low" },
    });

    await service.client.session.prompt({ sessionID: session.id, text: "Second turn." });
    await service.client.experimental.session.wait({ sessionID: session.id });
    const primaries = model.requests.filter((request) => request.kind === "primary");
    expect(primaries).toHaveLength(2);
    expect(JSON.stringify(primaries[0]!.body)).toContain("Original fixture instructions.");
    expect(JSON.stringify(primaries[1]!.body)).toContain("Edited fixture instructions.");
    // OpenCode keeps the session's system prompt and tells the model the agent's instructions changed.
    expect(JSON.stringify(primaries[1]!.body)).toContain(
      "Your instructions as the Helper agent changed",
    );
  } finally {
    if (service) await service.stop();
    await model.stop();
    rmSync(configRoot, { recursive: true, force: true });
  }
}, 120_000);
