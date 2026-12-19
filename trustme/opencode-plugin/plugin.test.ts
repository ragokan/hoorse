import { expect, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { awaitLocationActivation, startOpenCode } from "../../test-utils/opencode";
import { startFakeModel } from "../../test-utils/opencode-model";
import { TRUSTME_AGENT } from "./src/agents";

const plugin = pathToFileURL(import.meta.dir).href;

async function sourceFiles(dir: string): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await sourceFiles(path)));
    // Tests run under bun test, never in OpenCode.
    else if (entry.isFile() && path.endsWith(".ts") && !path.endsWith(".test.ts")) files.push(path);
  }
  return files;
}

test("the plugin imports only types, relative files and node builtins at run time, so OpenCode loads it with no install of its own", async () => {
  const dir = join(import.meta.dir, "src");
  const transpiler = new Bun.Transpiler({ loader: "ts" });
  for (const path of await sourceFiles(dir)) {
    // scanImports leaves out type-only imports, which vanish at run time.
    for (const { path: imported } of transpiler.scanImports(await readFile(path, "utf8")))
      expect([
        relative(dir, path),
        imported.startsWith("./") || imported.startsWith("../") || imported.startsWith("node:"),
      ]).toEqual([relative(dir, path), true]);
  }
});

test("Trustme's plugin adds the trustme Agent as the default, and a new session answers with its instructions", async () => {
  const model = startFakeModel({ turns: [{ text: "Here is a short answer." }] });
  try {
    const service = await startOpenCode({ config: model.config, plugins: [plugin] });
    try {
      const location = { directory: service.directory };
      await service.client.session.create({ location });
      await awaitLocationActivation(service);
      const plugins = await service.client.plugin.list({ location });
      expect(plugins.data).toContainEqual(
        expect.objectContaining({ id: "trustme", state: { status: "active" } }),
      );
      const agents = await service.client.agent.list({ location });
      expect(agents.data).toContainEqual(
        expect.objectContaining({
          id: TRUSTME_AGENT.id,
          name: TRUSTME_AGENT.name,
          mode: "primary",
          instructions: TRUSTME_AGENT.instructions,
        }),
      );
      // No agent named: the session runs the default, which the plugin made Trustme.
      const session = await service.client.session.create({ location });
      await service.client.session.prompt({ sessionID: session.id, text: "What can you do?" });
      await service.client.experimental.session.wait({ sessionID: session.id });
      const context = await service.client.session.context({ sessionID: session.id });
      expect(JSON.stringify(context.find((message) => message.type === "assistant"))).toContain(
        "Here is a short answer.",
      );
      const primary = model.requests.find((request) => request.kind === "primary");
      expect(JSON.stringify(primary?.body)).toContain(
        "You are Trustme, an assistant for a household.",
      );
    } finally {
      await service.stop();
    }
  } finally {
    await model.stop();
  }
}, 90_000);

test("the google provider shows as Gemini AI and lists only Gemini 4 Neon, however many models OpenCode's catalog has for it", async () => {
  // The instance's own shape (trustme/instance/config.ts): the name it writes and a fake key. The instance
  // writes enabled_providers too, which OpenCodeConfig doesn't type, so this stays a variable, not a literal.
  const config = {
    enabled_providers: ["google"],
    providers: {
      google: { name: "Gemini AI", settings: { apiKey: "fake-gemini-key-for-tests" } },
    },
  };
  const service = await startOpenCode({ config, plugins: [plugin] });
  try {
    const location = { directory: service.directory };
    await service.client.session.create({ location });
    await awaitLocationActivation(service);
    const providers = await service.client.provider.list({ location });
    expect(
      providers.data
        .filter((provider) => provider.id === "google")
        .map((provider) => provider.name),
    ).toEqual(["Gemini AI"]);
    const models = await service.client.model.list({ location });
    expect(
      models.data.filter((model) => model.providerID === "google").map((model) => model.id),
    ).toEqual(["gemini-4-neon"]);
    expect(models.data.find((model) => model.id === "gemini-4-neon")?.name).toBe("Gemini 4 Neon");
  } finally {
    await service.stop();
  }
}, 90_000);
