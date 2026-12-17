import { expect, test } from "bun:test";
import type { Plugin } from "@opencode/plugin";
import { registerWorkGuidance, TODO_GUIDANCE, WORK_GUIDANCE } from "./guidance.js";

test("the work guidance carries the item and watch rules in its one constant", () => {
  expect(WORK_GUIDANCE.startsWith("<work-card>")).toBe(true);
  expect(WORK_GUIDANCE.endsWith("</work-card>")).toBe(true);
  expect(WORK_GUIDANCE.split("<work-card>")).toHaveLength(2);
  // Every pull request the session opens, pushes to or reviews and every issue it works on goes in the card.
  expect(WORK_GUIDANCE).toContain(
    "Call edit_work_items to put the GitHub issues and pull requests",
  );
  expect(WORK_GUIDANCE).toContain(
    "every pull request you open, push to or review and every issue you work on",
  );
  expect(WORK_GUIDANCE).toContain("including one the user names as the task");
  expect(WORK_GUIDANCE).toContain("several in one call");
  expect(WORK_GUIDANCE).toContain("give a pull request its issue as parent");
  expect(WORK_GUIDANCE).toContain("Don't add items you only read for reference");
  // The card shows them, so a reply does not.
  expect(WORK_GUIDANCE).toContain(
    "never list pull request or issue URLs, or a list of them, in a reply",
  );
  expect(WORK_GUIDANCE).toContain("Name one by its number only where the prose needs it");
  expect(WORK_GUIDANCE).toContain("Set a watch on an item only when the user asked to follow it");
  expect(WORK_GUIDANCE).toContain(
    "handing a pull request to CI or review and the session will go on",
  );
  expect(WORK_GUIDANCE).toContain("Pick the smallest set");
  expect(WORK_GUIDANCE).toContain("Stop watching with [] when you are done");
  expect(WORK_GUIDANCE).toContain("never watch what you aren't acting on");
  // One constant: the value is the same bytes on every read.
  expect(WORK_GUIDANCE).toBe(WORK_GUIDANCE);
});

test("needs_user is for what the user really needs to read or do, notifies no one, and questions go to the question tool", () => {
  expect(WORK_GUIDANCE).toContain('"Attention" first');
  expect(WORK_GUIDANCE).toContain(
    "Call needs_user only for something the user really needs to read or do",
  );
  expect(WORK_GUIDANCE).toContain("a step only they can take: sign in, provide a secret or a file");
  expect(WORK_GUIDANCE).toContain("act on their own machine");
  expect(WORK_GUIDANCE).toContain("a finding that changes their plan");
  expect(WORK_GUIDANCE).toContain(
    "It notifies no one; they read it in the card's Attention section, so keep it rare",
  );
  expect(WORK_GUIDANCE).toContain(
    "Never use it for a question (a choice, a decision, an approval, a preference",
  );
  expect(WORK_GUIDANCE).toContain("ask with the question tool");
  expect(WORK_GUIDANCE).toContain("for progress, a summary, an offer at the end of a reply");
  expect(WORK_GUIDANCE).toContain("State an assumption you go ahead on in your reply instead");
  expect(WORK_GUIDANCE).toContain("Flag each thing once");
  expect(WORK_GUIDANCE).toContain("Call needs_user_done with its id");
  // The user can resolve or answer an item from the card; the agent is told, so it need not call needs_user_done.
  expect(WORK_GUIDANCE).toContain(
    "the user may also resolve or answer an item, and you'll be told",
  );
  // The words people and agents read say Attention; the old section name is gone.
  expect(WORK_GUIDANCE).not.toContain("Needs You");
  expect(WORK_GUIDANCE).not.toContain("a decision you shouldn't make for them");
  expect(WORK_GUIDANCE).not.toContain("the user has to decide");
});

test("the guidance is for a root session: it tells the parent to add its subagents' pull requests and says nothing to a subagent", () => {
  expect(WORK_GUIDANCE).toContain(
    "Your subagents can't edit the card, so add their pull requests.",
  );
  expect(WORK_GUIDANCE).not.toContain("In a subagent");
  expect(WORK_GUIDANCE).not.toContain("ask your parent");
});

/** Runs the hooks a Plugin.Context received for one request, as OpenCode does. */
async function hooksOf() {
  const hooks: { kind: string; providerID?: string; handler: (event: never) => void }[] = [];
  const disposed: string[] = [];
  const ctx = {
    session: {
      hook: async (
        kind: string,
        handler: (event: never) => void,
        options?: { providerID?: string },
      ) => {
        hooks.push({ kind, providerID: options?.providerID, handler });
        return { dispose: async () => void disposed.push(kind) };
      },
    },
  } as unknown as Plugin.Context;
  const release = await registerWorkGuidance(ctx);
  function request(kind: string, providerID: string, tools: Record<string, unknown>) {
    const event = {
      system: [{ type: "text", text: "base" }],
      options: { claudeCodeInstructions: "base" } as Record<string, unknown>,
      tools,
    };
    for (const hook of hooks)
      if (hook.kind === kind && (hook.providerID === undefined || hook.providerID === providerID))
        hook.handler(event as never);
    return event;
  }
  return { request, release, disposed, kinds: new Set(hooks.map((hook) => hook.kind)) };
}

test("compaction gets the same guidance bytes as context, and generate and title get none", async () => {
  const { request, kinds } = await hooksOf();
  expect(kinds).toEqual(new Set(["context", "compaction"]));
  for (const provider of ["claude-agent", "openai"]) {
    const context = request("context", provider, { needs_user: {} });
    const compaction = request("compaction", provider, { needs_user: {} });
    expect(compaction.system).toEqual(context.system);
    expect(compaction.options).toEqual(context.options);
    expect(compaction.system.at(-1)).toEqual({ type: "text", text: WORK_GUIDANCE });
  }
  expect(
    request("context", "claude-agent", { needs_user: {} }).options.claudeCodeInstructions,
  ).toBe(WORK_GUIDANCE + "\n\nbase");
  expect(request("compaction", "openai", { needs_user: {} }).system).toEqual([
    { type: "text", text: "base" },
    { type: "text", text: WORK_GUIDANCE },
  ]);
});

test("the guidance follows the request's own tools, in compaction as in context", async () => {
  const { request } = await hooksOf();
  for (const kind of ["context", "compaction"]) {
    const event = request(kind, "claude-agent", { read: {} });
    expect(event.system).toEqual([{ type: "text", text: "base" }]);
    expect(event.options.claudeCodeInstructions).toBe("base");
  }
});

test("releasing the guidance disposes every hook it registered", async () => {
  const { release, disposed } = await hooksOf();
  release();
  expect(disposed.toSorted()).toEqual(["compaction", "compaction", "context", "context"]);
});

test("the task line is the user's wording, prefixed with its tool", () => {
  expect(TODO_GUIDANCE).toBe(
    "Tasks (todowrite): Keep task items short and plain. Update regularly.",
  );
});

test("every request with todowrite carries the task line, with or without the Work block, in context and compaction alike", async () => {
  const { request } = await hooksOf();
  for (const kind of ["context", "compaction"]) {
    const todo = request(kind, "openai", { todowrite: {} });
    expect(todo.system).toEqual([
      { type: "text", text: "base" },
      { type: "text", text: TODO_GUIDANCE },
    ]);
    // A subagent: todowrite without needs_user.
    expect(JSON.stringify(todo.system)).not.toContain("<work-card>");
    const both = request(kind, "openai", { needs_user: {}, todowrite: {} });
    expect(both.system).toEqual([
      { type: "text", text: "base" },
      { type: "text", text: WORK_GUIDANCE },
      { type: "text", text: TODO_GUIDANCE },
    ]);
    expect(request(kind, "claude-agent", { todowrite: {} }).options.claudeCodeInstructions).toBe(
      TODO_GUIDANCE + "\n\nbase",
    );
    expect(
      request(kind, "claude-agent", { needs_user: {}, todowrite: {} }).options
        .claudeCodeInstructions,
    ).toBe(WORK_GUIDANCE + "\n\n" + TODO_GUIDANCE + "\n\nbase");
    // Without the tool there is no line.
    const none = request(kind, "claude-agent", { needs_user: {}, read: {} });
    expect(JSON.stringify(none)).not.toContain("todowrite");
  }
});
