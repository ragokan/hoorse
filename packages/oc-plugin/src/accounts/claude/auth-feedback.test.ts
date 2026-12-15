import { expect, test } from "bun:test";
import type { SessionMessageInfo } from "@opencode/client";
import { turnProducedOutput } from "./auth-feedback";

const user = { type: "user", id: "u", time: { created: 1 }, text: "go" };
const assistant = (content: unknown[]) => ({
  type: "assistant",
  id: "a",
  time: { created: 2 },
  agent: "build",
  model: { providerID: "claude-agent", id: "sonnet" },
  content,
});
const history =
  (...newestFirst: unknown[]) =>
  async () =>
    newestFirst as unknown as SessionMessageInfo[];

test("reasoning or an empty failed attempt allows the one retry", async () => {
  expect(await turnProducedOutput("s", history(assistant([]), user))).toBe(false);
  expect(
    await turnProducedOutput(
      "s",
      history(assistant([{ type: "reasoning", text: "thinking" }]), user),
    ),
  ).toBe(false);
});

test("text, any tool call, or an unreadable history forbids a replay", async () => {
  const tool = {
    type: "tool",
    id: "t",
    name: "read",
    state: { status: "streaming" },
    time: { created: 2 },
  };
  expect(
    await turnProducedOutput("s", history(assistant([{ type: "text", text: "Hi" }]), user)),
  ).toBe(true);
  expect(await turnProducedOutput("s", history(assistant([]), assistant([tool]), user))).toBe(true);
  expect(
    await turnProducedOutput("s", async () => {
      throw new Error("history unavailable");
    }),
  ).toBe(true);
  // No user message in reach: the turn's start is unknown.
  expect(await turnProducedOutput("s", history(assistant([])))).toBe(true);
});
