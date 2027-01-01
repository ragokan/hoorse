// cc-proxy's model list as the claude-agent provider shows it: the service, its catalog and its
// connection, for models.test.ts and models-probe.e2e.test.ts.
import { expect } from "bun:test";
import type { Database } from "bun:sqlite";
import { startIsolated, until, type IsolatedOptions } from "./isolated";

// cc-proxy's models.json as deployed: the picker list `cc-proxy run` injects into SDK launches.
export const models: NonNullable<IsolatedOptions["models"]> = {
  list: [
    { model: "claude-opus-5-5", label: "Claude Opus 5.5", behavesAs: "claude-opus-5-5" },
    { model: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", behavesAs: "claude-sonnet-5-5" },
    { model: "claude-haiku-5-5", label: "Claude Haiku 5.5", behavesAs: "claude-haiku-5-5" },
    { model: "claude-fable-5-2", label: "Claude Fable 5.2", behavesAs: "claude-fable-5-1" },
  ],
};
export const efforts = ["low", "medium", "high", "xhigh", "max"];
type ModelList = typeof models;
const listing = (list: ModelList) =>
  list.list.map((model) => ({
    id: model.model,
    name: model.label,
    context: model.contextWindow ?? 1_000_000,
    variants: efforts,
  }));
const pluginStorageKey = (id: string, key: string) =>
  `plugin:${Array.from(id, (char) => char.charCodeAt(0).toString(16).padStart(4, "0")).join("")}:${key}`;
const catalogKey = pluginStorageKey("opencode.provider.claude-agent", "models");
// No providers["claude-agent"] block: the list must come from cc-proxy alone.
export async function start(env?: Record<string, string>, list = models) {
  return startIsolated({
    models: list,
    env,
    config: {
      model: "claude-agent/claude-opus-5-5#xhigh",
    },
  });
}

export type Service = Awaited<ReturnType<typeof start>>;

export async function catalog(service: Service) {
  const query = `?location[directory]=${encodeURIComponent(service.root)}`;
  const response: {
    data: {
      providerID: string;
      id: string;
      name: string;
      limit: { context: number };
      variants?: { id: string }[];
      status?: string;
    }[];
  } = await service.call(`/api/model${query}`);
  return response.data
    .filter((model) => model.providerID === "claude-agent" && model.status !== "deprecated")
    .map((model) => ({
      id: model.id,
      name: model.name,
      context: model.limit.context,
      variants: (model.variants ?? []).map((variant) => variant.id),
    }));
}

async function defaultModel(service: Service) {
  const query = `?location[directory]=${encodeURIComponent(service.root)}`;
  const response: {
    data: { providerID: string; id: string } | null;
  } = await service.call(`/api/model/default${query}`);
  return response.data && `${response.data.providerID}/${response.data.id}`;
}

// Waits for the expected catalog, then returns whatever is there so a failure shows the actual list.
export async function settled(service: Service, list = models, timeout = 20_000) {
  const end = Date.now() + timeout;
  let current = await catalog(service);
  while (Date.now() < end && JSON.stringify(current) !== JSON.stringify(listing(list))) {
    await Bun.sleep(100);
    current = await catalog(service);
  }
  return current;
}

export async function expectCatalog(service: Service, list = models) {
  expect(await settled(service, list)).toEqual(listing(list));
  await until(async () => (await defaultModel(service)) === "claude-agent/claude-opus-5-5");
  expect(await defaultModel(service)).toBe("claude-agent/claude-opus-5-5");
}

export async function integration(service: Service) {
  const query = `?location[directory]=${encodeURIComponent(service.root)}`;
  const response: {
    data: { connections: { type: string; id?: string; status?: unknown }[] };
  } = await service.call(`/api/integration/claude-agent${query}`);
  return response.data.connections;
}
export async function connections(service: Service) {
  return (await integration(service)).map((connection) => connection.id);
}
export function setSavedCatalog(database: Database, value: unknown) {
  database.run("DELETE FROM kv WHERE key = ?", [catalogKey]);
  if (value !== undefined)
    database.run("INSERT INTO kv (key, value, time_created, time_updated) VALUES (?, ?, ?, ?)", [
      catalogKey,
      JSON.stringify(value),
      Date.now(),
      Date.now(),
    ]);
}

// The launcher, its feeder and cc-proxy exec in place, so a proxied Claude keeps cc-proxy's PID.
// A launch that missed setup's ccProxyPath resolves cc-proxy by name and hits the PATH shadow.
export async function launchesWithoutProxy(service: Service) {
  const proxied = new Set((await service.records(".proxy")).map((record) => record.pid));
  const direct = (await service.records()).filter((record) => !proxied.has(record.pid)).length;
  const fallback = (
    await Bun.file(service.env.S1_LOG + ".fallback")
      .text()
      .catch(() => "")
  )
    .split("\n")
    .filter(Boolean).length;
  return direct + fallback;
}
