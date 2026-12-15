import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Plugin } from "@opencode/plugin";
import { registerTurnContext, turnContextText } from "./turn-context";

let root = "";

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "trustme-turn-context-"));
  await mkdir(join(root, "daemon"));
  await writeFile(
    join(root, "daemon", "people.json"),
    JSON.stringify({
      people: [
        { id: "alex", name: "Alex" },
        { id: "sam", name: "Sam" },
      ],
    }),
  );
  await writeFile(
    join(root, "daemon", "people-instructions.json"),
    JSON.stringify({ instructions: { sam: { revision: 2, body: "Answer in short sentences." } } }),
  );
});

afterAll(() => rm(root, { recursive: true, force: true }));

type Hook = (input: {
  system: { type: "text"; text: string }[];
  messages: unknown[];
}) => Promise<void>;

function fakeContext() {
  const hooks: Hook[] = [];
  const ctx = {
    session: {
      hook: async (name: string, callback: Hook) => {
        expect(name).toBe("context");
        hooks.push(callback);
        return { dispose: async () => undefined };
      },
    },
  } as unknown as Plugin.Context;
  return { ctx, hooks };
}

test("the author's name and personal instructions follow the turn", async () => {
  expect(await turnContextText(root, "alex")).toBe("The latest message was sent by Alex.");
  expect(await turnContextText(root, "sam")).toBe(
    "The latest message was sent by Sam.\n\nSam's personal instructions, for the messages Sam sends:\nAnswer in short sentences.",
  );
  // Someone not in people.json is named by id.
  expect(await turnContextText(root, "robin")).toBe("The latest message was sent by robin.");
});

test("the hook adds one system part for the latest user message's author, and none for an automation turn", async () => {
  const { ctx, hooks } = fakeContext();
  await registerTurnContext(ctx, root);
  const [hook] = hooks;
  if (!hook) throw new Error("no hook");
  const authored = {
    system: [{ type: "text" as const, text: "base" }],
    messages: [
      { role: "user", content: [], metadata: { trustme: { author: "alex" } } },
      { role: "assistant", content: [] },
      { role: "user", content: [], metadata: { trustme: { author: "sam" } } },
    ],
  };
  await hook(authored);
  expect(authored.system.map((part) => part.text)).toEqual([
    "base",
    await turnContextText(root, "sam"),
  ]);
  const automation = {
    system: [{ type: "text" as const, text: "base" }],
    messages: [{ role: "user", content: [] }],
  };
  await hook(automation);
  expect(automation.system).toHaveLength(1);
});

test("without the instance root the hook is not registered", async () => {
  const { ctx, hooks } = fakeContext();
  expect(await registerTurnContext(ctx, undefined)).toBeUndefined();
  expect(hooks).toHaveLength(0);
});
