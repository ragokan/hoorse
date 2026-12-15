import { expect, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { awaitLocationActivation, startOpenCode } from "../../test-utils/opencode";
import { startFakeModel } from "../../test-utils/opencode-model";
import { TRUSTME_AGENT } from "./src/agents";

const plugin = pathToFileURL(import.meta.dir).href;

test("the plugin imports only types at run time, so OpenCode loads it with no install of its own", async () => {
  const dir = join(import.meta.dir, "src");
  // Only the entry's own files; the tool modules under src/<area>/ use Node built-ins and relative imports.
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".ts")) continue;
    const source = await readFile(join(dir, entry.name), "utf8");
    for (const [line] of source.matchAll(/^import .*$/gm))
      expect([entry.name, /^import type |from "\.\//.test(line)]).toEqual([entry.name, true]);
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
