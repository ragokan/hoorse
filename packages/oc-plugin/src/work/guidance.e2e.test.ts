import { afterEach, expect, test } from "bun:test";
import type { Fixture, FixtureOptions } from "../delegation/fixture-service.js";
import { callTool } from "../delegation/fixture-tools.js";
import { sharedServices } from "../delegation/shared-service.js";
import { TODO_GUIDANCE, WORK_GUIDANCE } from "./guidance";
import { readWork } from "./shared.js";
import { WORK_TOOL_NAMES } from "./tools.js";

const shared = sharedServices();
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

async function start(options: FixtureOptions = {}) {
  const service = await shared(options);
  cleanups.push(() => shared.release(service));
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

/** A subagent of `parentID`, with one turn of its own. */
async function askChild(service: Fixture, parentID: string) {
  const child = await service.client.session.create({ parentID });
  await service.client.session.prompt({ sessionID: child.id, text: "Say hello." });
  await service.client.experimental.session.wait({ sessionID: child.id });
  return child.id;
}

function primaries(service: Fixture) {
  return service.model.requests.filter(
    (request) => request.model === "scripted" && request.kind === "primary",
  );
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
}, 60_000);

test("an agent without needs_user gets no guidance", async () => {
  const service = await start({
    workerPermissions: [{ action: "needs_user", resource: "*", effect: "deny" }],
  });
  await ask(service, "worker");
  const [request] = requestsFor(service, "worker");
  const body = JSON.stringify(request!.body);
  expect(toolNames(request!.body)).not.toContain("needs_user");
  expect(body).not.toContain("<work-card>");
}, 60_000);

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
}, 60_000);

test("an agent without needs_user gets no guidance in its compaction request either", async () => {
  const service = await start({
    workerPermissions: [{ action: "needs_user", resource: "*", effect: "deny" }],
  });
  const sessionID = await ask(service, "worker");
  await compact(service, sessionID);
  const compaction = service.model.requests.find((request) => request.kind === "compaction");
  expect(toolNames(compaction!.body)).not.toContain("needs_user");
  expect(JSON.stringify(compaction!.body)).not.toContain("<work-card>");
}, 60_000);

test("a title request carries no guidance", async () => {
  const service = await start();
  service.turns.push({ text: "Hello." });
  await ask(service, undefined);
  const title = service.model.requests.find((request) => request.kind === "title");
  expect(title).toBeDefined();
  expect(JSON.stringify(title!.body)).not.toContain("<work-card>");
}, 60_000);

test("a root session has the Work tools and the guidance, and its subagent has neither", async () => {
  const service = await start();
  const rootID = await ask(service, undefined);
  await askChild(service, rootID);
  const [root, child] = primaries(service);
  expect(root).toBeDefined();
  expect(child).toBeDefined();
  expect(toolNames(root!.body)).toEqual(expect.arrayContaining([...WORK_TOOL_NAMES]));
  expect(JSON.stringify(root!.body).split("<work-card>")).toHaveLength(2);
  // The child still has its other tools, so the request is not simply tool-less.
  expect(toolNames(child!.body)).toContain("question");
  for (const name of WORK_TOOL_NAMES) expect(toolNames(child!.body)).not.toContain(name);
  expect(JSON.stringify(child!.body)).not.toContain("<work-card>");
}, 60_000);

test("a subagent's forced Work call fails cleanly and files nothing", async () => {
  const service = await start();
  const rootID = await ask(service, undefined);
  const childID = (await service.client.session.create({ parentID: rootID })).id;
  const calls: [string, Record<string, unknown>][] = [
    ["needs_user", { title: "Pick the admin route slug" }],
    ["needs_user_done", { id: "need_x" }],
    ["edit_work_items", { add: ["acme/widget#1"] }],
  ];
  for (const [name, input] of calls) {
    const state = await callTool(service.client, childID, name, input);
    expect(state.status).toBe("error");
    expect(JSON.stringify(state)).toContain(`Tool is not available for this request: ${name}`);
  }
  expect(readWork(await service.client.session.get({ sessionID: childID }))).toBeNull();
  expect(readWork(await service.client.session.get({ sessionID: rootID }))).toBeNull();
}, 30_000);

test("a subagent's compaction request carries no Work tools or guidance either", async () => {
  const service = await start();
  const rootID = await ask(service, undefined);
  const childID = await askChild(service, rootID);
  await compact(service, childID);
  const [, child] = primaries(service);
  const compactions = service.model.requests.filter((request) => request.kind === "compaction");
  const compaction = compactions.at(-1);
  expect(compaction).toBeDefined();
  expect(toolNames(compaction!.body)).toEqual(toolNames(child!.body));
  for (const name of WORK_TOOL_NAMES) expect(toolNames(compaction!.body)).not.toContain(name);
  expect(JSON.stringify(compaction!.body)).not.toContain("<work-card>");
}, 30_000);

function count(body: unknown, text: string) {
  return JSON.stringify(body).split(JSON.stringify(text).slice(1, -1)).length - 1;
}

test("an agent with the todo tool gets the task line once, root or subagent, and a subagent gets no Work block", async () => {
  const service = await start({ todo: true });
  const rootID = await ask(service, undefined);
  await askChild(service, rootID);
  const [root, child] = primaries(service);
  expect(toolNames(root!.body)).toContain("todowrite");
  expect(toolNames(child!.body)).toContain("todowrite");
  expect(count(root!.body, TODO_GUIDANCE)).toBe(1);
  expect(count(root!.body, WORK_GUIDANCE)).toBe(1);
  expect(count(child!.body, TODO_GUIDANCE)).toBe(1);
  expect(JSON.stringify(child!.body)).not.toContain("<work-card>");
}, 60_000);

test("an agent without the todo tool gets no task line", async () => {
  const service = await start();
  await ask(service, undefined);
  const [request] = primaries(service);
  expect(toolNames(request!.body)).not.toContain("todowrite");
  expect(JSON.stringify(request!.body)).not.toContain("Tasks (todowrite)");
}, 60_000);

test("compaction keeps the task line in the same bytes as the request it summarizes, and a title request has none", async () => {
  const service = await start({ todo: true });
  const rootID = await ask(service, undefined);
  await compact(service, rootID);
  const [primary] = primaries(service);
  const compaction = service.model.requests.find((request) => request.kind === "compaction");
  expect(count(compaction!.body, TODO_GUIDANCE)).toBe(1);
  expect(systemPrompt(compaction!)).toBe(systemPrompt(primary!));
  expect(toolNames(compaction!.body)).toEqual(toolNames(primary!.body));
  const title = service.model.requests.find((request) => request.kind === "title");
  expect(title).toBeDefined();
  expect(JSON.stringify(title!.body)).not.toContain("Tasks (todowrite)");
}, 30_000);
