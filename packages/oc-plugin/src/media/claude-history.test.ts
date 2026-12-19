import { expect, test } from "bun:test";
import { OpenCode } from "@opencode/client";
import { Brand } from "effect";
import { memoryContext } from "../runtime/fixtures/storage.js";
import type {
  SessionRequestMessage,
  SessionContext,
  SessionHooks,
  SessionDomain,
} from "@opencode/plugin/promise/session";
import { historyOf, resumeKind, toPrompt } from "./fixtures/claude-history";
import { photoPng } from "./fixtures/png";
import { budgetMessages } from "./messages";
import { registerImageBudget } from "./register";

const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
const shot = (id: string, mime: string, data: string): SessionRequestMessage[] => [
  { role: "assistant", content: [{ type: "tool-call", id, name: "shot", input: { id } }] },
  {
    role: "tool",
    content: [
      {
        type: "tool-result",
        id,
        name: "shot",
        result: {
          type: "content",
          value: [{ type: "file", uri: `data:${mime};base64,${data}`, mime, name: `${id}.png` }],
        },
      },
    ],
  },
];
const prompt: SessionRequestMessage = {
  role: "user",
  content: [{ type: "text", text: "Take screenshots" }],
};
const steps = (data: string, count: number): SessionRequestMessage[] => [
  prompt,
  ...["a", "b", "c", "d"].slice(0, count).flatMap((id) => shot(id, "image/png", data)),
];

async function contextHook() {
  const sdk = OpenCode.make({ baseUrl: "http://127.0.0.1:1" });
  const hooks: { [K in keyof SessionHooks]?: (event: SessionHooks[K]) => Promise<void> | void } =
    {};

  const hook: SessionDomain["hook"] = async (kind, run) => {
    Object.assign(hooks, { [kind]: run });
    return { dispose: async () => {} };
  };
  await registerImageBudget({
    ...memoryContext(),
    session: { ...sdk.session, ...sdk.experimental.session, hook },
  });
  const context = hooks.context;
  if (!context) throw new Error("Missing context hook");
  return (providerID: string, messages: SessionRequestMessage[], sessionID = "ses_a") =>
    context({
      sessionID: Brand.nominal<SessionContext["sessionID"]>()(sessionID),
      agent: Brand.nominal<SessionContext["agent"]>()("worker"),
      model: {
        providerID: Brand.nominal<SessionContext["model"]["providerID"]>()(providerID),
        id: Brand.nominal<SessionContext["model"]["id"]>()("model"),
      },
      system: [],
      options: {},
      messages,
      tools: {},
    });
}

// The large PNG is the case that changes: a downscale turns it into a JPEG a quarter the size.
const png = base64(photoPng(1800, 300));

test("a Claude session's history hashes the same after the upgrade, so it keeps resuming", async () => {
  const context = await contextHook();
  // What the deployed plugin left alone is what the session stored at its last step.
  const stored = { history: historyOf(toPrompt(steps(png, 2))) };
  const next = steps(png, 3);
  const through = structuredClone(next);
  await context("claude-agent", through);
  expect(through).toEqual(next);
  expect(resumeKind(toPrompt(through), stored)).toBe("catch-up");
  // The same step with every image downscaled, as the context hook used to do, would restart it.
  const downscaled = structuredClone(next);
  await budgetMessages(downscaled);
  expect(downscaled).not.toEqual(next);
  expect(resumeKind(toPrompt(downscaled), stored)).toBe("changed");
}, 30_000);

test("a native session still gets its images downscaled in the hook", async () => {
  const context = await contextHook();
  const messages = steps(png, 1);
  await context("anthropic", messages);
  const part = messages[2].content[0];
  if (part.type !== "tool-result" || part.result.type !== "content")
    throw new Error("Expected tool content");
  const file = part.result.value[0];
  if (file.type !== "file") throw new Error("Expected file");
  expect(file.mime).toBe("image/jpeg");
}, 30_000);
