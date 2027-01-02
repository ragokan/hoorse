import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { awaitActivePlugins, startOpenCode } from "../../test-utils/opencode";
import { startFakeModel } from "../../test-utils/opencode-model";
import { TRUSTME_AGENT } from "./src/agents";
import {
  parseModelRef,
  parseTrustmeAgents,
  registerTrustmeAgents,
  trustmeAgentsPath,
  type TrustmeAgentDraft,
} from "./src/agents/register";

const plugin = pathToFileURL(import.meta.dir).href;

function entry(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "helper-alex",
    name: "Helper – Alex",
    model: "claude-agent/claude-opus-5-5#high",
    instructions: "You help Alex with the fixtures.",
    permissions: [
      { action: "*", resource: "*", effect: "ask" },
      { action: "read", resource: "*", effect: "allow" },
      { action: "browser_act", resource: "*", effect: "allow" },
    ],
    // Entries written while agents had a browser keep this key and that rule: nothing reads them.
    browser: true,
    google: { gmail: false, calendar: false },
    messageAgents: [],
    ...overrides,
  };
}

test("model refs split provider/model#variant and reject malformed refs", () => {
  expect(parseModelRef("claude-agent/claude-opus-5-5#high")).toEqual({
    providerID: "claude-agent",
    id: "claude-opus-5-5",
    variant: "high",
  });
  expect(parseModelRef("google/gemini-4-neon")).toEqual({
    providerID: "google",
    id: "gemini-4-neon",
  });
  expect(typeof parseModelRef("")).toBe("string");
  expect(typeof parseModelRef("missing-slash")).toBe("string");
  expect(typeof parseModelRef("provider/model#")).toBe("string");
  expect(typeof parseModelRef("provider/model#a#b")).toBe("string");
  expect(typeof parseModelRef("provider/model with space")).toBe("string");
});

test("trustme-agents.json parser accepts the contract shape and skips invalid entries with a logged reason", () => {
  const logs: string[] = [];
  const good = entry();
  const directory = "/srv/fixture/agents/helper-alex";
  const text = JSON.stringify({
    agents: {
      [directory]: good,
      "/srv/fixture/agents/wrong-name": entry({ id: "other-id" }),
      "/srv/fixture/agents/bad-id": entry({ id: "Bad_ID" }),
      "/srv/fixture/agents/bad-model": entry({ id: "bad-model", model: "nope" }),
      "/srv/fixture/agents/bad-permissions": entry({
        id: "bad-permissions",
        permissions: [{ action: "bash", resource: "*", effect: "maybe" }],
      }),
      "/srv/fixture/agents/bad-google": entry({ id: "bad-google", google: "yes" }),
      "/srv/fixture/agents/helper-alex-2": entry({ id: "helper-alex" }),
      "relative/path": entry({ id: "relative-path" }),
    },
  });
  // The duplicate id check is deterministic only after the first valid entry; the folder mismatch above is caught first.
  const parsed = parseTrustmeAgents(text, (line) => logs.push(line));
  expect(parsed).toHaveLength(1);
  expect(parsed[0]).toEqual({
    directory,
    id: "helper-alex",
    name: "Helper – Alex",
    model: { providerID: "claude-agent", id: "claude-opus-5-5", variant: "high" },
    modelString: "claude-agent/claude-opus-5-5#high",
    instructions: "You help Alex with the fixtures.",
    permissions: [
      { action: "*", resource: "*", effect: "ask" },
      { action: "read", resource: "*", effect: "allow" },
      { action: "browser_act", resource: "*", effect: "allow" },
    ],
    google: { gmail: false, calendar: false },
    messageAgents: [],
  });
  expect(logs.length).toBeGreaterThanOrEqual(7);
  expect(logs.some((line) => line.includes("does not match folder name"))).toBe(true);
  expect(logs.some((line) => line.includes("bad-permissions"))).toBe(true);
  expect(logs.some((line) => line.includes("bad-google"))).toBe(true);
  expect(logs.some((line) => line.includes("bad-model"))).toBe(true);

  const malformedLogs: string[] = [];
  expect(parseTrustmeAgents("{not json", (line) => malformedLogs.push(line))).toEqual([]);
  expect(malformedLogs[0]).toContain("not valid JSON");
  const wrongShapeLogs: string[] = [];
  expect(
    parseTrustmeAgents(JSON.stringify({ nope: [] }), (line) => wrongShapeLogs.push(line)),
  ).toEqual([]);
  expect(wrongShapeLogs[0]).toContain("agents object");

  const duplicateLogs: string[] = [];
  const duplicate = parseTrustmeAgents(
    JSON.stringify({ agents: { "/srv/a/helper-alex": entry(), "/srv/b/helper-alex": entry() } }),
    (line) => duplicateLogs.push(line),
  );
  expect(duplicate).toHaveLength(1);
  expect(duplicateLogs[0]).toContain("duplicate agent id");
});

test("the reader finds trustme-agents.json in OPENCODE_CONFIG_DIR or XDG_CONFIG_HOME/opencode", () => {
  expect(trustmeAgentsPath({ OPENCODE_CONFIG_DIR: "/srv/instance/config/opencode" })).toBe(
    "/srv/instance/config/opencode/trustme-agents.json",
  );
  expect(trustmeAgentsPath({ XDG_CONFIG_HOME: "/srv/xdg" })).toBe(
    "/srv/xdg/opencode/trustme-agents.json",
  );
  expect(trustmeAgentsPath({})).toBeUndefined();
});

test("registerTrustmeAgents adds each valid entry with base instructions, model, mode and permissions", () => {
  const root = mkdtempSync(join(tmpdir(), "trustme-reader-"));
  try {
    const file = join(root, "trustme-agents.json");
    writeFileSync(
      file,
      JSON.stringify({
        agents: {
          // The stored "shell denied" is lifted with the sandbox on; a narrower shell rule stays.
          "/srv/fixture/agents/helper-alex": entry({
            permissions: [
              { action: "*", resource: "*", effect: "ask" },
              { action: "read", resource: "*", effect: "allow" },
              { action: "shell", resource: "*", effect: "deny" },
              { action: "shell", resource: "rm *", effect: "deny" },
            ],
          }),
          "/srv/fixture/agents/invalid": entry({ id: "invalid", model: "bad" }),
        },
      }),
    );
    const drafts = new Map<string, TrustmeAgentDraft>();
    const logs: string[] = [];
    const editor = {
      list: () => [{ id: "helper-alex" }, { id: "general" }],
      update(id: string, update: (agent: TrustmeAgentDraft) => void) {
        const draft = drafts.get(id) ?? { name: "", mode: "all", permissions: [] };
        update(draft);
        drafts.set(id, draft);
      },
    };
    registerTrustmeAgents(editor, { file, log: (line) => logs.push(line), computers: true });
    expect([...drafts.keys()]).toEqual(["helper-alex", "general"]);
    // Outside the agent's folder its rules are its own; in it, what they deny holds for the others.
    expect(drafts.get("general")!.permissions).toEqual([]);
    expect(drafts.get("helper-alex")).toEqual({
      name: "Helper – Alex",
      mode: "primary",
      model: { providerID: "claude-agent", id: "claude-opus-5-5", variant: "high" },
      instructions: `${TRUSTME_AGENT.instructions}\n\nYou help Alex with the fixtures.`,
      permissions: [
        { action: "*", resource: "*", effect: "ask" },
        { action: "read", resource: "*", effect: "allow" },
        { action: "shell", resource: "rm *", effect: "deny" },
      ],
    });
    expect(logs[0]).toContain("invalid");
    registerTrustmeAgents(editor, { file, log: () => undefined, folderAgent: "helper-alex" });
    expect(drafts.get("general")!.permissions).toEqual([
      { action: "shell", resource: "*", effect: "deny" },
      { action: "shell", resource: "rm *", effect: "deny" },
    ]);
    // Without the sandbox (a bare checkout) the stored rule holds: no command runs on the host.
    registerTrustmeAgents(editor, { file, log: () => undefined });
    expect(drafts.get("helper-alex")!.permissions).toContainEqual({
      action: "shell",
      resource: "*",
      effect: "deny",
    });
    const missingDrafts = new Map<string, TrustmeAgentDraft>();
    registerTrustmeAgents(
      {
        list: () => [],
        update: (id, update) => {
          const draft: TrustmeAgentDraft = { name: "", mode: "all", permissions: [] };
          update(draft);
          missingDrafts.set(id, draft);
        },
      },
      { file: join(root, "missing.json"), log: () => undefined },
    );
    expect(missingDrafts.size).toBe(0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the isolated OpenCode honours a folder's opencode.json default_agent and the entry's instructions reach the model", async () => {
  const model = startFakeModel({ turns: [{ text: "Entry answer." }] });
  const configRoot = mkdtempSync(join(tmpdir(), "trustme-plugin-config-"));
  const configDir = join(configRoot, "opencode");
  const agentDir = join(configRoot, "agents", "helper-alex");
  const config: typeof model.config & {
    providers: Record<string, { models?: Record<string, { variants?: Array<{ id: string }> }> }>;
  } = JSON.parse(JSON.stringify(model.config));
  config.providers["hoorse-test"].models!.scripted.variants = [{ id: "high" }];
  mkdirSync(configDir, { recursive: true });
  mkdirSync(agentDir, { recursive: true });
  writeFileSync(
    join(configDir, "opencode.json"),
    JSON.stringify({ ...config, update: "disable", plugins: [plugin] }),
  );
  writeFileSync(
    join(configDir, "trustme-agents.json"),
    JSON.stringify({
      agents: {
        [agentDir]: entry({
          model: "hoorse-test/scripted#high",
          instructions: "Fixture entry instructions reach the model.",
          permissions: [
            { action: "*", resource: "*", effect: "ask" },
            { action: "read", resource: "*", effect: "allow" },
            { action: "edit", resource: "AGENTS.md", effect: "deny" },
          ],
        }),
      },
    }),
  );
  writeFileSync(join(agentDir, "opencode.json"), JSON.stringify({ default_agent: "helper-alex" }));
  writeFileSync(join(agentDir, "AGENTS.md"), "# Helper\n\nProject file instructions.\n");
  let service: Awaited<ReturnType<typeof startOpenCode>> | undefined;
  try {
    service = await startOpenCode({
      config,
      plugins: [plugin],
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
    await awaitActivePlugins({ client: service.client, directory: agentDir }, "trustme");
    const agents = await service.client.agent.list({ location });
    const helper = agents.data.find((agent) => agent.id === "helper-alex");
    expect(helper).toBeDefined();
    expect(helper).toMatchObject({
      id: "helper-alex",
      name: "Helper – Alex",
      mode: "primary",
      model: { providerID: "hoorse-test", id: "scripted", variant: "high" },
      instructions: `${TRUSTME_AGENT.instructions}\n\nFixture entry instructions reach the model.`,
    });
    expect(helper!.permissions).toContainEqual({
      action: "edit",
      resource: "AGENTS.md",
      effect: "deny",
    });
    expect(agents.data).toContainEqual(
      expect.objectContaining({ id: TRUSTME_AGENT.id, mode: "primary" }),
    );

    await service.client.session.prompt({ sessionID: session.id, text: "Say hello." });
    await service.client.experimental.session.wait({ sessionID: session.id });
    const context = await service.client.session.context({ sessionID: session.id });
    expect(JSON.stringify(context.find((message) => message.type === "assistant"))).toContain(
      "Entry answer.",
    );
    const primary = model.requests.find((request) => request.kind === "primary");
    expect(primary).toBeDefined();
    expect(JSON.stringify(primary!.body)).toContain(TRUSTME_AGENT.instructions);
    expect(JSON.stringify(primary!.body)).toContain("Fixture entry instructions reach the model.");
  } finally {
    if (service) await service.stop();
    await model.stop();
    rmSync(configRoot, { recursive: true, force: true });
  }
}, 90_000);
