import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Plugin } from "@opencode/plugin";
import type { Info, ToolContext } from "@opencode/plugin/promise/tool";
import { TRUSTME_AGENT } from "../agents";
import { standIn } from "../stand-in";
import { createCardTools } from "./tools";
import { loadCards, moveCard, resizeCard } from "./store";

let root = "";
let agentDir = "";
let otherDir = "";
let settingsFile = "";

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "trustme-cards-"));
  agentDir = join(root, "agents", "helper");
  otherDir = join(root, "elsewhere");
  settingsFile = join(root, "trustme-agents.json");
  await mkdir(agentDir, { recursive: true });
  await mkdir(otherDir, { recursive: true });
  await writeFile(settingsFile, JSON.stringify({ agents: { [agentDir]: {} } }));
});
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

const callIn = (directory: string) => {
  const ctx = standIn<Plugin.Context>({ location: { directory }, options: {} });
  const tools = createCardTools(ctx, { root, settingsFile });
  return async (name: string, input: Record<string, unknown>) => {
    const tool = tools.find((entry: Info) => entry.name === name);
    if (!tool) throw new Error(name + " missing");
    const result = await tool.execute(
      input,
      standIn<ToolContext>({
        sessionID: "ses_1",
        agent: "trustme",
        messageID: "msg_1",
        id: "call_1",
        signal: new AbortController().signal,
      }),
    );
    const parts = Array.isArray(result.content) ? result.content : [];
    return parts.map((part) => (part.type === "text" ? part.text : "")).join("\n");
  };
};

test("an agent sets a card, replaces it by id where it stands, and removes it", async () => {
  const call = callIn(agentDir);
  expect(
    await call("dashboard_card_set", {
      id: "mail",
      kind: "number",
      title: "Unread mail",
      value: 12,
    }),
  ).toContain("mail");
  await call("dashboard_card_set", {
    id: "tip",
    kind: "note",
    title: "Tip",
    text: "Water the plants",
  });
  await call("dashboard_card_set", {
    id: "mail",
    kind: "number",
    title: "Unread mail",
    value: 9,
    delta: "-3",
    trend: "down",
  });
  const cards = await loadCards(agentDir);
  expect(cards.map((card) => card.id)).toEqual(["mail", "tip"]);
  expect(cards[0]).toMatchObject({
    size: "small",
    props: { label: "Unread mail", value: 9, delta: "-3" },
  });
  expect(
    JSON.parse(await readFile(join(agentDir, "dashboard-cards.json"), "utf8")).cards,
  ).toHaveLength(2);
  expect(await call("dashboard_card_remove", { id: "tip" })).toBe("Removed.");
  expect(await call("dashboard_card_remove", { id: "tip" })).toBe("No card has that id.");
  expect((await loadCards(agentDir)).map((card) => card.id)).toEqual(["mail"]);
});

test("a bad card is refused with what to fix, and writes nothing", async () => {
  const call = callIn(agentDir);
  await expect(
    call("dashboard_card_set", { id: "x", kind: "chart", title: "X", chart: { variant: "donut" } }),
  ).rejects.toThrow("Fix the input");
  await expect(call("dashboard_card_set", { id: "x", kind: "number", title: "X" })).rejects.toThrow(
    "value",
  );
  expect((await loadCards(agentDir)).map((card) => card.id)).toEqual(["mail"]);
});

test("the 13th card is refused until one is removed", async () => {
  const call = callIn(agentDir);
  for (let i = 0; i < 11; i++)
    await call("dashboard_card_set", { id: "n" + i, kind: "note", title: "N", text: "x" });
  await expect(
    call("dashboard_card_set", { id: "over", kind: "note", title: "N", text: "x" }),
  ).rejects.toThrow("at most 12");
  await call("dashboard_card_remove", { id: "n0" });
  await call("dashboard_card_set", { id: "over", kind: "note", title: "N", text: "x" });
  expect(await loadCards(agentDir)).toHaveLength(12);
});

test("the cards work only in an agent's folder", async () => {
  const call = callIn(otherDir);
  await expect(
    call("dashboard_card_set", { id: "x", kind: "note", title: "N", text: "x" }),
  ).rejects.toThrow("agent's own folder");
});

test("the daemon's edits resize and swap, and refuse what is not there", async () => {
  expect(await resizeCard(agentDir, "mail", "large")).toBe(true);
  expect((await loadCards(agentDir))[0].size).toBe("large");
  expect(await resizeCard(agentDir, "nope", "small")).toBe(false);
  expect(await moveCard(agentDir, "mail", "earlier")).toBe(false);
  expect(await moveCard(agentDir, "mail", "later")).toBe(true);
  expect((await loadCards(agentDir)).map((card) => card.id).slice(0, 2)).toEqual(["n1", "mail"]);
});

test("the base instructions name the tools the plugin registers", () => {
  const names = createCardTools(
    standIn<Plugin.Context>({ location: { directory: agentDir }, options: {} }),
    {},
  ).map((tool) => tool.name);
  expect(names.length).toBe(2);
  for (const name of names) expect(TRUSTME_AGENT.instructions).toContain(name);
});
