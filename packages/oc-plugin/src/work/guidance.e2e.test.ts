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

type Request = Fixture["model"]["requests"][number];

/** The system prompt without the model's own name, which differs between the two models here. */
function systemPrompt(request: Request) {
  const [system] = (request.body as { messages: { content: string }[] }).messages;
  return system!.content.replace(/^- (Name|Model ID): .*\n/gm, "");
}

async function compact(service: Fixture, sessionID: string) {
  await service.client.session.compact({ sessionID });
  await service.client.experimental.session.wait({ sessionID });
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

test("a compaction request carries the same system prompt as the request it summarizes", async () => {
  const service = await start();
  service.turns.push({ text: "Hello." });
  const sessionID = await ask(service, undefined);
  await compact(service, sessionID);
  const [primary] = requestsFor(service, "scripted");
  const compaction = service.model.requests.find((request) => request.kind === "compaction");
  expect(toolNames(compaction!.body)).toEqual(toolNames(primary!.body));
  const system = systemPrompt(primary!);
  expect(system.endsWith(WORK_GUIDANCE)).toBe(true);
  expect(systemPrompt(compaction!)).toBe(system);
});

test("an agent without needs_user gets no guidance in its compaction request either", async () => {
  const service = await start({
    workerPermissions: [{ action: "needs_user", resource: "*", effect: "deny" }],
  });
  const sessionID = await ask(service, "worker");
  await compact(service, sessionID);
  const compaction = service.model.requests.find((request) => request.kind === "compaction");
  expect(toolNames(compaction!.body)).not.toContain("needs_user");
  expect(JSON.stringify(compaction!.body)).not.toContain("<work-card>");
});

test("a title request carries no guidance", async () => {
  const service = await start();
  service.turns.push({ text: "Hello." });
  await ask(service, undefined);
  const title = service.model.requests.find((request) => request.kind === "title");
  expect(title).toBeDefined();
  expect(JSON.stringify(title!.body)).not.toContain("<work-card>");
});
