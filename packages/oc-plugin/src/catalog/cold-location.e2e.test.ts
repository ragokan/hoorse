import { expect, test } from "bun:test";
import path from "node:path";
import { mkdir } from "node:fs/promises";
import { registerService, startOpenCode } from "../../test-utils/opencode";
import { startFakeModel } from "../../test-utils/opencode-model";

// OpenCode 2.5.1 activates a Location on its first request and meanwhile answers its catalogs from
// what has loaded: nothing, then everything but the config's providers. This plugin's RPCs answer
// from about a second before the inventory lists it, so a caller that does not wait for the
// inventory got a model picker without the configured providers (or an empty one).
test("a cold Location's catalog RPCs never answer without the config's providers", async () => {
  const model = startFakeModel({ turns: [] });
  const service = await startOpenCode({
    plugins: [path.join(import.meta.dir, "fixtures/plugin")],
    config: model.config,
  });
  try {
    await registerService(service);
    const headers = {
      authorization: `Basic ${btoa(`opencode:${service.password}`)}`,
      "content-type": "application/json",
    };
    const call = async (directory: string, method: string) => {
      const url = new URL(`/api/rpc/opencode-improved/${method}`, service.url);
      url.searchParams.set("location[directory]", directory);
      const response = await fetch(url, { method: "POST", headers, body: '{"input":{}}' });
      const body = (await response.json()) as { type?: string; output?: { data: unknown[] } };
      if (response.status === 400 && body.type === "rpc.unavailable") return undefined;
      expect(response.status).toBe(200);
      return body.output!.data as { id: string; providerID?: string }[];
    };
    // Read each never-loaded folder from its first request, as a client's first visit does,
    // until both lists have answered; record every answer.
    const answers = await Promise.all(
      ["first", "second", "third", "fourth"].map(async (name) => {
        const directory = path.join(service.root, name);
        await mkdir(directory, { recursive: true });
        const seen = { models: [] as string[][], providers: [] as string[][] };
        const deadline = performance.now() + 30_000;
        while (seen.models.length === 0 || seen.providers.length === 0) {
          expect(performance.now()).toBeLessThan(deadline);
          const [models, providers] = await Promise.all([
            call(directory, "catalog.model.list"),
            call(directory, "catalog.provider.list"),
          ]);
          if (models) seen.models.push([...new Set(models.map((item) => item.providerID!))]);
          if (providers) seen.providers.push(providers.map((item) => item.id));
          await Bun.sleep(25);
        }
        return seen;
      }),
    );
    for (const seen of answers) {
      for (const providers of [...seen.models, ...seen.providers])
        expect(providers).toContain("hoorse-test");
    }
  } finally {
    await service.stop();
    await model.stop();
  }
}, 120_000);
