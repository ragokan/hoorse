import { afterEach, expect, test } from "bun:test";
import { startService, type Fixture, type FixtureOptions } from "../delegation/fixture-service.js";
import { WORK_GUIDANCE } from "./guidance";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

async function start(options: FixtureOptions = {}) {
  const service = await startService(options);
  cleanups.push(() => service.close());
  return service;
}

function requestsFor(service: Fixture, model: string) {
  return service.model.requests.filter((request) => request.model === model);
}

function toolNames(body: unknown) {
  const tools = (body as { tools: { function: { name: string } }[] }).tools;
  return tools.map((tool) => tool.function.name);
}

async function ask(service: Fixture, agent: string | undefined) {
  const session = await service.client.session.create({
    location: { directory: service.directory },
    ...(agent ? { agent } : {}),
  });
  await service.client.session.prompt({ sessionID: session.id, text: "Say hello." });
  await service.client.experimental.session.wait({ sessionID: session.id });
  return session.id;
}

test("a non-Claude agent with needs_user gets the guidance once in its request", async () => {
  const service = await start();
  service.turns.push({ text: "Hello." });
  await ask(service, undefined);
  const [request] = requestsFor(service, "scripted");
  const body = JSON.stringify(request!.body);
  expect(toolNames(request!.body)).toContain("needs_user");
  expect(body).toContain(JSON.stringify(WORK_GUIDANCE).slice(1, -1));
  expect(body.split("<work-card>")).toHaveLength(2);
});

test("an agent without needs_user gets no guidance", async () => {
  const service = await start({
    workerPermissions: [{ action: "needs_user", resource: "*", effect: "deny" }],
  });
  await ask(service, "worker");
  const [request] = requestsFor(service, "worker");
  const body = JSON.stringify(request!.body);
  expect(toolNames(request!.body)).not.toContain("needs_user");
  expect(body).not.toContain("<work-card>");
});
