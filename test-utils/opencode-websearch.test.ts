import { expect, test } from "bun:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname } from "node:path";
import { awaitLocationActivation, startOpenCode, type OpenCodeConfig } from "./opencode.js";
import { waitFor } from "./bun.js";

const agents = ["general", "explore"] as const;
const fixture = pathToFileURL(
  dirname(fileURLToPath(new URL("./fixtures/websearch/server.mjs", import.meta.url))),
).href;

async function withDeadline<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("event stream deadline")), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function scriptedCall(
  model: string,
  count: number,
  childReport = false,
): { name: string; args: object } | undefined {
  if (model.startsWith("parent-")) {
    const name = agents[Number(model.slice(7))];
    // Native may wake the parent after its first final answer, or coalesce the report into it.
    if (!name || count > 3 || (count === 3 && !childReport))
      throw new Error("Parent script exhausted");
    if (count === 0) return { name: "websearch", args: { query: "fixture parent" } };
    if (count === 1)
      return {
        name: "subagent",
        args: {
          agent: name,
          description: "Fixture child",
          prompt: "Search the web",
        },
      };
    return undefined;
  }
  if (model.startsWith("child-")) {
    if (!agents[Number(model.slice(6))] || count > 1) throw new Error("Child script exhausted");
    return count === 0 ? { name: "websearch", args: { query: "fixture child" } } : undefined;
  }
  throw new Error("Unknown model");
}

// The native OpenAI provider speaks Responses, not Chat Completions. Fail closed on every
// unexpected endpoint and model so this fixture cannot accidentally reach a real provider.
function startResponses() {
  const requests: { model: string; body: unknown }[] = [];
  const cursors = new Map<string, number>();
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (new URL(request.url).pathname !== "/v1/responses")
        return new Response("Unexpected endpoint", { status: 404 });
      if (request.method !== "POST") return new Response("POST required", { status: 405 });
      const body: unknown = await request.json();
      if (!body || typeof body !== "object" || !("model" in body) || typeof body.model !== "string")
        return new Response("Missing model", { status: 400 });
      const model = body.model;
      requests.push({ model, body });
      const primary = "tools" in body && Array.isArray(body.tools);
      const count = cursors.get(model) ?? 0;
      if (primary) cursors.set(model, count + 1);
      // Native title/summary work can use the active model rather than the configured alias.
      // Provider requests contain the rendered envelope, not the stored synthetic metadata.
      const childReport = JSON.stringify(body).includes(
        JSON.stringify('<background-result kind="subagent" sessionID=').slice(1, -1),
      );
      const call = primary ? scriptedCall(model, count, childReport) : undefined;
      const item = call
        ? {
            id: "fc_1",
            type: "function_call",
            call_id: "call_1",
            name: call.name,
            arguments: JSON.stringify(call.args),
          }
        : {
            id: "msg_1",
            type: "message",
            role: "assistant",
            status: "completed",
            content: [{ type: "output_text", text: "Fixture finished", annotations: [] }],
          };
      const events = [
        {
          type: "response.output_item.added",
          output_index: 0,
          item: call ? { ...item, arguments: "" } : { ...item, content: [] },
        },
        ...(call
          ? [
              {
                type: "response.function_call_arguments.done",
                item_id: "fc_1",
                output_index: 0,
                arguments: JSON.stringify(call.args),
              },
            ]
          : []),
        { type: "response.output_item.done", output_index: 0, item },
        {
          type: "response.completed",
          response: {
            id: "resp_1",
            object: "response",
            status: "completed",
            model,
            output: [item],
            usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
          },
        },
      ];
      return new Response(
        events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("") + "data: [DONE]\n\n",
        { headers: { "content-type": "text/event-stream" } },
      );
    },
  });
  return { requests, url: `http://127.0.0.1:${server.port}/v1`, stop: () => server.stop(true) };
}

test("native OpenAI search runs without prompts in build and delegated agents", async () => {
  const model = startResponses();
  const allow = [{ action: "*", resource: "*", effect: "allow" as const }];
  const template = JSON.parse(
    await Bun.file(new URL("../scripts/opencode/opencode.jsonc.in", import.meta.url)).text(),
  );
  const models = Object.fromEntries(
    [
      ...agents.flatMap((_, i) => [`parent-${i}`, `child-${i}`]),
      "title",
      "summary",
      "compaction",
    ].map((id) => [
      id,
      { limit: { context: 128_000, output: 4096 }, capabilities: { tools: true } },
    ]),
  );
  const config: OpenCodeConfig = {
    websearch: template.websearch,
    permissions: template.permissions,
    model: "openai/parent-0",
    providers: {
      openai: {
        package: "@opencode/ai/providers/openai",
        settings: { baseURL: model.url, apiKey: "fixture-only" },
        models,
      },
    },
    agents: {
      build: { permissions: allow },
      ...Object.fromEntries(
        agents.map((name, i) => [
          name,
          { mode: "subagent", model: `openai/child-${i}`, permissions: allow },
        ]),
      ),
      title: { model: "openai/title" },
      summary: { model: "openai/summary" },
      compaction: { model: "openai/compaction" },
    },
  };
  let service: Awaited<ReturnType<typeof startOpenCode>> | undefined;
  let consume: Promise<void> | undefined;
  const abort = new AbortController();
  try {
    expect(template.websearch).toEqual({ provider: "exa" });
    expect(template.permissions).toContainEqual({
      action: "websearch",
      resource: "*",
      effect: "allow",
    });
    service = await startOpenCode({ config, plugins: [fixture] });
    const prompts: string[] = [];
    const ready = Promise.withResolvers<void>();
    const events = service.client.event.subscribe({
      types: ["permission.asked", "form.created"],
      signal: abort.signal,
    });
    consume = (async () => {
      for await (const event of events) {
        if (event.type === "server.connected") ready.resolve();
        else prompts.push(event.type);
      }
    })();
    await withDeadline(ready.promise, 10_000);
    for (const [i, name] of agents.entries()) {
      const session = await service.client.session.create({
        location: { directory: service.directory },
        agent: "build",
        model: { providerID: "openai", id: `parent-${i}` },
      });
      if (i === 0) {
        await awaitLocationActivation(service);
        expect(
          (await service.client.websearch.providers({ location: { directory: service.directory } }))
            .data,
        ).toContainEqual(expect.objectContaining({ id: "exa", name: "Fixture Exa" }));
      }
      await service.client.session.prompt({ sessionID: session.id, text: "Search and delegate" });
      try {
        await service.client.experimental.session.wait(
          { sessionID: session.id },
          { signal: AbortSignal.timeout(12_000) },
        );
      } catch (error) {
        throw new Error(
          `Turn failed: ${JSON.stringify({ prompts, requests: model.requests, context: await service.client.session.context({ sessionID: session.id }), permissions: await service.client.permission.list({ sessionID: session.id }), forms: await service.client.session.form.list({ sessionID: session.id }) })}`,
          { cause: error },
        );
      }
      const children = (await service.client.session.list()).data.filter(
        (child) => child.parentID === session.id,
      );
      if (!children.length)
        throw new Error(
          `No child: ${JSON.stringify({ prompts, context: await service.client.session.context({ sessionID: session.id }), requests: model.requests.map((entry) => ({ model: entry.model, body: JSON.stringify(entry.body).slice(-3000) })) })}`,
        );
      expect(children).toHaveLength(1);
      expect(children[0].agent).toBe(name);
      await service.client.experimental.session.wait(
        { sessionID: children[0].id },
        { signal: AbortSignal.timeout(12_000) },
      );
      const client = service.client;
      await waitFor(
        async () => {
          const history = await client.session.context({ sessionID: session.id });
          const report = history.findIndex(
            (message) =>
              message.type === "synthetic" &&
              message.metadata?.source === "subagent" &&
              message.metadata.childID === children[0].id,
          );
          expect(report).toBeGreaterThanOrEqual(0);
          expect(history.slice(report + 1)).toContainEqual(
            expect.objectContaining({
              type: "assistant",
              content: expect.arrayContaining([
                expect.objectContaining({ type: "text", text: "Fixture finished" }),
              ]),
            }),
          );
          expect((await client.session.active())[session.id]).toBeUndefined();
        },
        { timeout: 12_000 },
      );
      for (const id of [session.id, children[0].id]) {
        const parts = (await service.client.session.context({ sessionID: id })).flatMap(
          (message) => (message.type === "assistant" ? message.content : []),
        );
        expect(parts).toContainEqual(
          expect.objectContaining({
            type: "tool",
            name: "websearch",
            state: expect.objectContaining({
              status: "completed",
              content: expect.arrayContaining([
                expect.objectContaining({ text: expect.stringContaining("Fixture result") }),
              ]),
            }),
          }),
        );
        expect(await service.client.permission.list({ sessionID: id })).toEqual([]);
        expect(await service.client.session.form.list({ sessionID: id })).toEqual([]);
      }
      for (const id of [`parent-${i}`, `child-${i}`]) {
        const calls = model.requests.filter(
          (request) =>
            request.model === id &&
            typeof request.body === "object" &&
            request.body !== null &&
            "tools" in request.body,
        );
        expect(JSON.stringify(calls[0].body)).toContain('"name":"websearch"');
        expect(JSON.stringify(calls[1].body)).toContain("Fixture result");
      }
    }
    expect(prompts).toEqual([]);
    abort.abort();
  } finally {
    abort.abort();
    await consume?.catch(() => {});
    await service?.stop();
    await model.stop();
  }
}, 120_000);

test.each([false, true])(
  "global websearch allow is decisive with wildcard ask (template rule: %s)",
  async (includeTemplatePermission) => {
    const template = JSON.parse(
      await Bun.file(new URL("../scripts/opencode/opencode.jsonc.in", import.meta.url)).text(),
    );
    const model = startResponses();
    const config: OpenCodeConfig = {
      websearch: template.websearch,
      permissions: [
        { action: "*", resource: "*", effect: "ask" },
        ...(includeTemplatePermission ? template.permissions : []),
      ],
      model: "openai/child-0",
      providers: {
        openai: {
          package: "@opencode/ai/providers/openai",
          settings: { baseURL: model.url, apiKey: "fixture-only" },
          models: {
            "child-0": {
              limit: { context: 128_000, output: 4096 },
              capabilities: { tools: true },
            },
          },
        },
      },
    };
    let service: Awaited<ReturnType<typeof startOpenCode>> | undefined;
    let consume: Promise<void> | undefined;
    const abort = new AbortController();
    try {
      service = await startOpenCode({ config, plugins: [fixture] });
      const prompts: string[] = [];
      const ready = Promise.withResolvers<void>();
      const asked = Promise.withResolvers<void>();
      const promptReceived = Promise.withResolvers<string>();
      const events = service.client.event.subscribe({
        types: ["permission.asked", "form.created"],
        signal: abort.signal,
      });
      consume = (async () => {
        for await (const event of events) {
          if (event.type === "server.connected") ready.resolve();
          else {
            prompts.push(event.type);
            promptReceived.resolve(event.type);
            if (event.type === "permission.asked") asked.resolve();
          }
        }
      })();
      await withDeadline(ready.promise, 10_000);
      const session = await service.client.session.create({
        location: { directory: service.directory },
        agent: "build",
      });
      await awaitLocationActivation(service);
      expect(
        (await service.client.websearch.providers({ location: { directory: service.directory } }))
          .data,
      ).toContainEqual(expect.objectContaining({ id: "exa", name: "Fixture Exa" }));
      await service.client.session.prompt({ sessionID: session.id, text: "Search the web" });
      if (!includeTemplatePermission) {
        await withDeadline(asked.promise, 10_000);
        expect(prompts).toEqual(["permission.asked"]);
        expect(await service.client.permission.list({ sessionID: session.id })).toContainEqual(
          expect.objectContaining({ action: "websearch" }),
        );
      } else {
        await Promise.race([
          service.client.experimental.session.wait(
            { sessionID: session.id },
            { signal: AbortSignal.any([abort.signal, AbortSignal.timeout(10_000)]) },
          ),
          promptReceived.promise.then((type) => {
            throw new Error(`Unexpected ${type} during websearch`);
          }),
        ]);
        const parts = (await service.client.session.context({ sessionID: session.id })).flatMap(
          (message) => (message.type === "assistant" ? message.content : []),
        );
        expect(parts).toContainEqual(
          expect.objectContaining({
            type: "tool",
            name: "websearch",
            state: expect.objectContaining({
              status: "completed",
              content: expect.arrayContaining([
                expect.objectContaining({ text: expect.stringContaining("Fixture result") }),
              ]),
            }),
          }),
        );
        const calls = model.requests.filter(
          (request) =>
            request.model === "child-0" &&
            typeof request.body === "object" &&
            request.body !== null &&
            "tools" in request.body,
        );
        expect(JSON.stringify(calls[0].body)).toContain('"name":"websearch"');
        expect(JSON.stringify(calls[1].body)).toContain("Fixture result");
        expect(prompts).toEqual([]);
        expect(await service.client.permission.list({ sessionID: session.id })).toEqual([]);
      }
      expect(await service.client.session.form.list({ sessionID: session.id })).toEqual([]);
    } finally {
      abort.abort();
      await consume?.catch(() => {});
      await service?.stop();
      await model.stop();
    }
  },
  60_000,
);

test("missing websearch provider selection creates a native chooser", async () => {
  const model = startResponses();
  const config: OpenCodeConfig = {
    permissions: [{ action: "*", resource: "*", effect: "allow" }],
    model: "openai/child-0",
    providers: {
      openai: {
        package: "@opencode/ai/providers/openai",
        settings: { baseURL: model.url, apiKey: "fixture-only" },
        models: {
          "child-0": {
            limit: { context: 128_000, output: 4096 },
            capabilities: { tools: true },
          },
        },
      },
    },
  };
  let service: Awaited<ReturnType<typeof startOpenCode>> | undefined;
  let consume: Promise<void> | undefined;
  const abort = new AbortController();
  try {
    service = await startOpenCode({ config, plugins: [fixture] });
    const ready = Promise.withResolvers<void>();
    const created = Promise.withResolvers<void>();
    const prompts: string[] = [];
    const events = service.client.event.subscribe({
      types: ["permission.asked", "form.created"],
      signal: abort.signal,
    });
    consume = (async () => {
      for await (const event of events) {
        if (event.type === "server.connected") ready.resolve();
        else {
          prompts.push(event.type);
          if (event.type === "form.created") created.resolve();
        }
      }
    })();
    await withDeadline(ready.promise, 10_000);
    const session = await service.client.session.create({
      location: { directory: service.directory },
      agent: "build",
    });
    await awaitLocationActivation(service);
    expect(
      (await service.client.websearch.providers({ location: { directory: service.directory } }))
        .data,
    ).toContainEqual(expect.objectContaining({ id: "exa", name: "Fixture Exa" }));
    await service.client.session.prompt({ sessionID: session.id, text: "Search the web" });
    await withDeadline(created.promise, 10_000);
    expect(prompts).toEqual(["form.created"]);
    expect(await service.client.permission.list({ sessionID: session.id })).toEqual([]);
    expect(await service.client.session.form.list({ sessionID: session.id })).toContainEqual(
      expect.objectContaining({
        metadata: expect.objectContaining({ kind: "websearch.provider" }),
      }),
    );
  } finally {
    abort.abort();
    await consume?.catch(() => {});
    await service?.stop();
    await model.stop();
  }
}, 60_000);
