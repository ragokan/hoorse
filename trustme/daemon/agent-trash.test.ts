// The trash backend against the isolated OpenCode: what deleting an agent finds, saves and removes, and that a saved
// chat imports back with its id (how a deleted agent is restored by hand).
import { expect, test } from "bun:test";
import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { startOpenCode } from "../../test-utils/opencode";
import { openCodeTrash } from "./agent-trash";
import { type OpenCodeCall, openCodeRequest } from "./opencode";

test("in the isolated OpenCode, an agent's chats with their subagents and its schedules are found, saved, removed and restorable", async () => {
  const service = await startOpenCode();
  try {
    const home = realpathSync(service.directory);
    const folder = join(home, "agents", "trip");
    mkdirSync(folder, { recursive: true });
    const authorization = `Basic ${Buffer.from(`opencode:${service.password}`).toString("base64")}`;
    const call: OpenCodeCall = async (method, path, query) => {
      const url = new URL(path, service.url);
      for (const [key, value] of Object.entries(query ?? {})) url.searchParams.set(key, value);
      // A POST or DELETE on a pooled connection OpenCode just closed fails (test-utils/opencode.ts).
      const response = await fetch(url, {
        method,
        headers: { authorization },
        keepalive: method === "GET",
      });
      const text = await response.text();
      return { status: response.status, data: text ? JSON.parse(text) : undefined };
    };
    const trash = openCodeTrash(openCodeRequest(call));
    const { client } = service;
    const main = await client.session.create({ title: "Main", location: { directory: folder } });
    const child = await client.session.create({
      title: "Helper",
      parentID: main.id,
      location: { directory: folder },
    });
    const other = await client.session.create({
      title: "Elsewhere",
      location: { directory: home },
    });
    const schedule = await client.experimental.automation.create({
      directory: folder,
      name: "Morning",
      trigger: { type: "cron", cron: "0 9 * * *" },
      action: { type: "prompt", prompt: "Good morning", to: { session: main.id } },
    });

    expect((await trash.sessions(folder)).sort()).toEqual([main.id, child.id].sort());
    expect(await trash.running()).toEqual(new Set());
    await trash.interrupt(main.id);
    const schedules = await trash.automations(folder);
    expect(schedules.map((item) => [item.id, item.status])).toEqual([[schedule.id, "active"]]);
    expect(await trash.automations(home)).toEqual([]);
    await trash.pauseAutomation(schedule.id);
    expect((await trash.automations(folder))[0]?.status).toBe("paused");
    await trash.resumeAutomation(schedule.id);
    expect((await trash.automations(folder))[0]?.status).toBe("active");

    const saved = await trash.exportSession(main.id);
    expect(saved).toMatchObject({ info: { id: main.id, title: "Main" } });
    expect(Array.isArray(saved.messages)).toBe(true);

    await trash.removeAutomation(schedule.id);
    await trash.removeSession(child.id);
    await trash.removeSession(main.id);
    await trash.removeSession(main.id); // already gone: not an error
    await trash.removeAutomation(schedule.id);
    expect(await trash.sessions(folder)).toEqual([]);
    expect(await trash.automations(folder)).toEqual([]);
    expect((await client.session.get({ sessionID: other.id })).title).toBe("Elsewhere");

    // Restoring by hand: the saved chat goes back with the same id. The import's own location places it; without one
    // OpenCode puts it in its home folder.
    const imported: Parameters<typeof client.experimental.session.import>[0] = JSON.parse(
      JSON.stringify({ ...saved, location: { directory: folder } }),
    );
    await client.experimental.session.import(imported);
    const back = await client.session.get({ sessionID: main.id });
    expect(back.title).toBe("Main");
    expect(back.location.directory).toBe(folder);
  } finally {
    await service.stop();
  }
}, 120_000);
