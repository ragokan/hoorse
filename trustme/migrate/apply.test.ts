import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { applyInstance, readManifest, type MigrationManifest } from "./apply";

function write(path: string, content: string | Buffer): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

function fakePng(): Buffer {
  const bytes = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes, 0);
  bytes.writeUInt32BE(256, 16);
  bytes.writeUInt32BE(256, 20);
  return bytes;
}

interface RecordedRequest {
  method: string;
  path: string;
  search: URLSearchParams;
  headers: Headers;
}

function makeRoot(): { root: string; manifest: MigrationManifest; png: Buffer } {
  const root = mkdtempSync(join(tmpdir(), "trustme-apply-"));
  const png = fakePng();
  write(join(root, "migrate", "icons", "health-alex.png"), png);
  write(join(root, "migrate", "icons", "image-sam.png"), png);
  const manifest: MigrationManifest = {
    version: 1,
    agents: [
      {
        slug: "health-alex",
        id: "health-alex",
        name: "Health - Alex",
        directory: join(root, "agents", "health-alex"),
        icon: "heart-pulse",
        color: "#38bdf8",
        png: "icons/health-alex.png",
      },
      {
        slug: "image-sam",
        id: "image-sam",
        name: "Image – Sam",
        directory: join(root, "agents", "image-sam"),
        icon: "bot",
        color: "#3ba88a",
        png: "icons/image-sam.png",
      },
    ],
    automations: [
      {
        agent: "mail-sam",
        directory: join(root, "agents", "mail-sam"),
        name: "Mail pass daily at 09:00",
        prompt: "Do the daily mail pass.",
        trigger: { type: "cron", cron: "0 9 * * *", tz: "Europe/Istanbul" },
        paused: true,
      },
      {
        agent: "study-robin",
        directory: join(root, "agents", "study-robin"),
        name: "Study later",
        prompt: "Study.",
        trigger: { type: "cron", cron: "0 9 * * *", tz: "UTC" },
        paused: true,
      },
    ],
  };
  write(join(root, "migrate", "manifest.json"), JSON.stringify(manifest));
  write(
    join(root, "daemon", "agents.json"),
    JSON.stringify({
      agents: {
        [join(root, "agents", "mail-sam")]: {
          private: true,
          sharedWith: ["alex"],
          mainSessionId: "ses_main_mail",
        },
      },
    }),
  );
  return { root, manifest, png };
}

test("apply updates project names and icons via projects.update and creates paused automations idempotently", async () => {
  const { root, png } = makeRoot();
  const requests: RecordedRequest[] = [];
  const projects = new Map<
    string,
    { id: string; name: string; icon: { override: string; color: string } }
  >();
  const automationsByDir = new Map<string, Array<Record<string, unknown>>>();
  let updateCalls = 0;
  let createCalls = 0;
  let pauseCalls = 0;
  let nextAutomation = 1;
  const expectedAuth = `Basic ${Buffer.from("opencode:fixture-pass").toString("base64")}`;
  const handlers = {
    location: (url: URL, body: Record<string, unknown> | undefined, request: Request) => {
      const directory = decodeURIComponent(request.headers.get("x-opencode-directory") ?? "");
      return Response.json({ directory, project: { id: `prj_${basename(directory)}` } });
    },
    plugin: () =>
      Response.json({ data: [{ id: "opencode-improved", state: { status: "active" } }] }),
    list: () => Response.json({ output: [...projects.values()] }),
    update: (_url: URL, body: Record<string, unknown> | undefined) => {
      updateCalls++;
      const input = body!.input as {
        projectID: string;
        name: string;
        icon: { override: string; color: string };
      };
      projects.set(input.projectID, { id: input.projectID, name: input.name, icon: input.icon });
      return Response.json({ output: { id: input.projectID, name: input.name, icon: input.icon } });
    },
    automationGet: (url: URL) =>
      Response.json({ data: automationsByDir.get(url.searchParams.get("directory") ?? "") ?? [] }),
    automationCreate: (_url: URL, body: Record<string, unknown> | undefined) => {
      createCalls++;
      const row = {
        id: `aut_${nextAutomation++}`,
        name: body!.name,
        directory: body!.directory,
        trigger: body!.trigger,
        action: body!.action,
        status: "active",
      };
      const directory = String(body!.directory);
      automationsByDir.set(directory, [...(automationsByDir.get(directory) ?? []), row]);
      return Response.json({ data: row });
    },
    automationPause: (id: string) => {
      pauseCalls++;
      for (const rows of automationsByDir.values())
        for (const row of rows) if (row.id === id) row.status = "paused";
      return Response.json({ data: { id, status: "paused" } });
    },
  };
  const route = (method: string, path: string) => {
    if (path === "/api/location") return handlers.location;
    if (path === "/api/plugin") return handlers.plugin;
    if (path === "/api/rpc/opencode-improved/projects.list") return handlers.list;
    if (path === "/api/rpc/opencode-improved/projects.update") return handlers.update;
    if (path === "/api/experimental/automation" && method === "GET") return handlers.automationGet;
    if (path === "/api/experimental/automation" && method === "POST")
      return handlers.automationCreate;
    const pause = /^\/api\/experimental\/automation\/([^/]+)\/pause$/.exec(path);
    if (pause && method === "POST") return () => handlers.automationPause(pause[1]!);
    return undefined;
  };
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      const body =
        request.method === "GET" || request.method === "HEAD"
          ? undefined
          : ((await request.json().catch(() => undefined)) as Record<string, unknown> | undefined);
      requests.push({
        method: request.method,
        path: url.pathname,
        search: url.searchParams,
        headers: request.headers,
      });
      if (request.headers.get("authorization") !== expectedAuth)
        return new Response("unauthorized", { status: 401 });
      const handler = route(request.method, url.pathname);
      if (!handler)
        return new Response(`unexpected ${request.method} ${url.pathname}`, { status: 404 });
      return handler(url, body, request);
    },
  });
  try {
    const options = { root, baseUrl: server.url.origin, password: "fixture-pass" };
    const first = await applyInstance(options);
    expect(first.icons).toEqual([
      { slug: "health-alex", status: "applied", projectID: "prj_health-alex" },
      { slug: "image-sam", status: "applied", projectID: "prj_image-sam" },
    ]);
    expect(updateCalls).toBe(2);
    expect(createCalls).toBe(1);
    expect(pauseCalls).toBe(1);
    expect(first.automations).toEqual([
      { agent: "mail-sam", name: "Mail pass daily at 09:00", status: "paused", id: "aut_1" },
      {
        agent: "study-robin",
        name: "Study later",
        status: "skipped: main session not created yet",
      },
    ]);
    const health = projects.get("prj_health-alex")!;
    expect(health.name).toBe("Health - Alex");
    expect(health.icon.color).toBe("#38bdf8");
    expect(health.icon.override).toBe(`data:image/png;base64,${png.toString("base64")}`);
    expect(projects.get("prj_image-sam")!.name).toBe("Image – Sam");
    const createBody = requests.find(
      (item) => item.method === "POST" && item.path === "/api/experimental/automation",
    )!;
    const created = JSON.parse(JSON.stringify([...automationsByDir.values()][0]![0]!));
    expect(created.action).toEqual({
      type: "prompt",
      prompt: "Do the daily mail pass.",
      to: { session: "ses_main_mail" },
    });
    expect(created.trigger).toEqual({ type: "cron", cron: "0 9 * * *", tz: "Europe/Istanbul" });
    const controlDir = join(root, "opencode", "data", "opencode-improved", "control");
    const update = requests.find(
      (item) => item.path === "/api/rpc/opencode-improved/projects.update",
    )!;
    expect(decodeURIComponent(update.headers.get("x-opencode-directory") ?? "")).toBe(controlDir);
    expect(createBody.search.size).toBe(0);
    const authSeen = requests.every((item) => item.headers.get("authorization") === expectedAuth);
    expect(authSeen).toBe(true);

    const second = await applyInstance(options);
    expect(second.icons.every((item) => item.status === "unchanged")).toBe(true);
    expect(updateCalls).toBe(2);
    expect(createCalls).toBe(1);
    expect(pauseCalls).toBe(1);
    expect(second.automations[0]).toEqual({
      agent: "mail-sam",
      name: "Mail pass daily at 09:00",
      status: "paused",
      id: "aut_1",
    });
  } finally {
    await server.stop(true);
    rmSync(root, { recursive: true, force: true });
  }
});

test("an existing active automation is paused, and a non-paused one is left active", async () => {
  const { root, manifest } = makeRoot();
  manifest.automations = [
    { ...manifest.automations[0]!, paused: true },
    { ...manifest.automations[0]!, name: "Keep running", paused: false },
    { ...manifest.automations[0]!, name: "Changed prompt", paused: true },
  ];
  write(join(root, "migrate", "manifest.json"), JSON.stringify(manifest));
  const paused: string[] = [];
  const baseRow = (id: string, name: string) => ({
    id,
    name,
    trigger: { type: "cron", cron: "0 9 * * *", tz: "Europe/Istanbul" },
    action: {
      type: "prompt",
      prompt: "Do the daily mail pass.",
      to: { session: "ses_main_mail" },
    },
    tz: "Europe/Istanbul",
    status: "active",
  });
  const existing = [
    baseRow("aut_existing_pause", "Mail pass daily at 09:00"),
    baseRow("aut_existing_keep", "Keep running"),
    {
      ...baseRow("aut_existing_mismatch", "Changed prompt"),
      action: { type: "prompt", prompt: "A different prompt.", to: { session: "ses_main_mail" } },
    },
  ];
  let creates = 0;
  const expectedAuth = `Basic ${Buffer.from("opencode:fixture-pass").toString("base64")}`;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      if (request.headers.get("authorization") !== expectedAuth)
        return new Response("unauthorized", { status: 401 });
      if (url.pathname === "/api/experimental/automation" && request.method === "GET")
        return Response.json(existing);
      if (url.pathname === "/api/experimental/automation" && request.method === "POST") {
        creates++;
        return new Response("should not create", { status: 500 });
      }
      const pause = /^\/api\/experimental\/automation\/([^/]+)\/pause$/.exec(url.pathname);
      if (pause) {
        paused.push(pause[1]!);
        return Response.json({ id: pause[1], status: "paused" });
      }
      return new Response("unexpected", { status: 404 });
    },
  });
  try {
    const outcome = await applyInstance({
      root,
      baseUrl: server.url.origin,
      password: "fixture-pass",
      applyIcons: false,
      applyAutomations: true,
    });
    expect(creates).toBe(0);
    expect(paused).toEqual(["aut_existing_pause"]);
    expect(outcome.automations).toEqual([
      {
        agent: "mail-sam",
        name: "Mail pass daily at 09:00",
        status: "paused",
        id: "aut_existing_pause",
      },
      { agent: "mail-sam", name: "Keep running", status: "active", id: "aut_existing_keep" },
      {
        agent: "mail-sam",
        name: "Changed prompt",
        status: "skipped: existing automation aut_existing_mismatch with this name differs",
        id: "aut_existing_mismatch",
      },
    ]);
  } finally {
    await server.stop(true);
    rmSync(root, { recursive: true, force: true });
  }
});

test("apply refuses a root without a manifest or service config", async () => {
  const root = mkdtempSync(join(tmpdir(), "trustme-apply-empty-"));
  try {
    expect(() => readManifest(root)).toThrow(/manifest not found/);
    await expect(applyInstance({ root })).rejects.toThrow(/manifest not found/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
